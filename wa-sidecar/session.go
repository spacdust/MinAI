package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"time"

	"go.mau.fi/whatsmeow"
	"go.mau.fi/whatsmeow/appstate"
	"go.mau.fi/whatsmeow/proto/waE2E"
	"go.mau.fi/whatsmeow/store"
	"go.mau.fi/whatsmeow/store/sqlstore"
	"go.mau.fi/whatsmeow/types"
	"go.mau.fi/whatsmeow/types/events"
	waLog "go.mau.fi/whatsmeow/util/log"
	"google.golang.org/protobuf/encoding/protojson"
	"google.golang.org/protobuf/proto"
)

var protoMarshaler = protojson.MarshalOptions{
	UseProtoNames:   false,
	UseEnumNumbers:  true,
	EmitUnpopulated: false,
	AllowPartial:    true,
}

type stderrLogger struct {
	module string
}

func (l stderrLogger) Warnf(msg string, args ...any) {
	fmt.Fprintf(os.Stderr, "[%s WARN] "+msg+"\n", append([]any{l.module}, args...)...)
}
func (l stderrLogger) Errorf(msg string, args ...any) {
	fmt.Fprintf(os.Stderr, "[%s ERROR] "+msg+"\n", append([]any{l.module}, args...)...)
}
func (l stderrLogger) Infof(msg string, args ...any) {}
func (l stderrLogger) Debugf(msg string, args ...any) {}
func (l stderrLogger) Sub(module string) waLog.Logger {
	return stderrLogger{module: l.module + "/" + module}
}

type AccountSession struct {
	accountId int
	dbPath    string

	mu        sync.Mutex
	db        *sql.DB
	container *sqlstore.Container
	device    *store.Device
	client    *whatsmeow.Client
	hub       *EventHub

	status      string
	lastQR      string
	phone       string
	lid         string
	name        string
	qrCancel    context.CancelFunc
	appStateSem sync.Mutex
}

type SessionManager struct {
	dataDir  string
	hub      *EventHub
	mu       sync.Mutex
	sessions map[int]*AccountSession
}

func NewSessionManager(dataDir string, hub *EventHub) *SessionManager {
	return &SessionManager{
		dataDir:  dataDir,
		hub:      hub,
		sessions: make(map[int]*AccountSession),
	}
}

func (m *SessionManager) getOrCreate(accountId int) *AccountSession {
	m.mu.Lock()
	defer m.mu.Unlock()
	if s, ok := m.sessions[accountId]; ok {
		return s
	}
	dbPath := filepath.Join(m.dataDir, fmt.Sprintf("whatsmeow-account-%d.db", accountId))
	s := &AccountSession{
		accountId: accountId,
		dbPath:    dbPath,
		hub:       m.hub,
		status:    "disconnected",
	}
	m.sessions[accountId] = s
	return s
}

func (m *SessionManager) getExisting(accountId int) *AccountSession {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.sessions[accountId]
}

func (m *SessionManager) DisconnectAll() {
	m.mu.Lock()
	list := make([]*AccountSession, 0, len(m.sessions))
	for _, s := range m.sessions {
		list = append(list, s)
	}
	m.mu.Unlock()

	for _, s := range list {
		s.Close(false)
	}
}

func (s *AccountSession) ensureClientLocked(ctx context.Context) (*whatsmeow.Client, error) {
	if s.client != nil {
		return s.client, nil
	}

	dsn := fmt.Sprintf("file:%s?_pragma=foreign_keys(1)&_pragma=journal_mode(WAL)&_pragma=busy_timeout(5000)", filepath.ToSlash(s.dbPath))
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, fmt.Errorf("open sqlite store: %w", err)
	}
	db.SetMaxOpenConns(1)

	log := stderrLogger{module: fmt.Sprintf("wm-%d", s.accountId)}
	container := sqlstore.NewWithDB(db, "sqlite", log)
	if err := container.Upgrade(ctx); err != nil {
		_ = container.Close()
		_ = db.Close()
		return nil, fmt.Errorf("upgrade sqlstore: %w", err)
	}

	deviceStore, err := container.GetFirstDevice(ctx)
	if err != nil {
		_ = container.Close()
		_ = db.Close()
		return nil, fmt.Errorf("get first device: %w", err)
	}

	cli := whatsmeow.NewClient(deviceStore, log)
	cli.EnableAutoReconnect = true
	cli.InitialAutoReconnect = true
	cli.EmitAppStateEventsOnFullSync = true
	cli.UseRetryMessageStore = true
	cli.AutomaticMessageRerequestFromPhone = true
	cli.AutoTrustIdentity = true

	cli.AddEventHandler(s.handleEvent)

	s.db = db
	s.container = container
	s.device = deviceStore
	s.client = cli
	return cli, nil
}

func (s *AccountSession) Connect(syncFullHistory bool, forceRestart bool) error {
	s.mu.Lock()
	defer s.mu.Unlock()

	if forceRestart && s.client != nil {
		s.closeLocked(false)
	}

	store.DeviceProps.RequireFullSync = proto.Bool(syncFullHistory)
	ctx := context.Background()
	cli, err := s.ensureClientLocked(ctx)
	if err != nil {
		return err
	}

	if cli.IsConnected() {
		return nil
	}

	s.status = "connecting"
	s.lastQR = ""

	if cli.Store.ID == nil {
		if s.qrCancel != nil {
			s.qrCancel()
			s.qrCancel = nil
		}
		qrCtx, cancel := context.WithCancel(context.Background())
		s.qrCancel = cancel
		qrChan, err := cli.GetQRChannel(qrCtx)
		if err != nil {
			cancel()
			s.qrCancel = nil
			return fmt.Errorf("get qr channel: %w", err)
		}
		go func() {
			for evt := range qrChan {
				switch evt.Event {
				case "code":
					s.mu.Lock()
					s.status = "qr"
					s.lastQR = evt.Code
					s.mu.Unlock()
					s.hub.Broadcast(SidecarEvent{
						"type":      "qr",
						"accountId": s.accountId,
						"code":      evt.Code,
					})
				case "timeout":
					s.mu.Lock()
					if s.status == "qr" {
						s.status = "disconnected"
						s.lastQR = ""
					}
					s.mu.Unlock()
					s.hub.Broadcast(SidecarEvent{
						"type":       "connection",
						"accountId":  s.accountId,
						"status":     "disconnected",
						"statusCode": 408,
						"reason":     "qr_timeout",
					})
				}
			}
		}()
	}

	if err := cli.Connect(); err != nil {
		s.status = "disconnected"
		return fmt.Errorf("whatsmeow connect: %w", err)
	}
	return nil
}

func (s *AccountSession) Close(wipeDB bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.closeLocked(wipeDB)
}

func (s *AccountSession) closeLocked(wipeDB bool) {
	if s.qrCancel != nil {
		s.qrCancel()
		s.qrCancel = nil
	}
	if s.client != nil {
		s.client.Disconnect()
		s.client = nil
	}
	if s.container != nil {
		_ = s.container.Close()
		s.container = nil
	}
	if s.db != nil {
		_ = s.db.Close()
		s.db = nil
	}
	s.device = nil
	s.status = "disconnected"
	s.lastQR = ""
	if wipeDB {
		s.phone = ""
		s.lid = ""
		s.name = ""
		_ = os.Remove(s.dbPath)
		_ = os.Remove(s.dbPath + "-wal")
		_ = os.Remove(s.dbPath + "-shm")
	}
}

func (s *AccountSession) Logout(wipeDB bool) error {
	s.mu.Lock()
	cli := s.client
	s.mu.Unlock()

	if cli != nil && cli.IsConnected() {
		ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
		_ = cli.Logout(ctx)
		cancel()
	}
	s.Close(wipeDB)
	return nil
}

func (s *AccountSession) Snapshot() map[string]any {
	s.mu.Lock()
	defer s.mu.Unlock()
	connected := s.client != nil && s.client.IsConnected() && s.status == "connected"
	registered := s.client != nil && s.client.Store != nil && s.client.Store.ID != nil
	return map[string]any{
		"accountId":  s.accountId,
		"status":     s.status,
		"connected":  connected,
		"registered": registered,
		"qr":         s.lastQR,
		"phone":      s.phone,
		"lid":        s.lid,
		"name":       s.name,
	}
}

func (s *AccountSession) getClient() (*whatsmeow.Client, error) {
	s.mu.Lock()
	cli := s.client
	s.mu.Unlock()
	if cli == nil {
		return nil, fmt.Errorf("WhatsApp belum terhubung")
	}
	return cli, nil
}

func (s *AccountSession) handleEvent(rawEvt any) {
	switch evt := rawEvt.(type) {
	case *events.PairSuccess:
		s.mu.Lock()
		if !evt.ID.IsEmpty() {
			s.phone = evt.ID.User
		}
		if !evt.LID.IsEmpty() {
			s.lid = evt.LID.ToNonAD().String()
		}
		if evt.BusinessName != "" {
			s.name = evt.BusinessName
		}
		s.mu.Unlock()

	case *events.Connected:
		s.mu.Lock()
		s.status = "connected"
		s.lastQR = ""
		if s.client != nil && s.client.Store != nil {
			if jid := s.client.Store.GetJID(); !jid.IsEmpty() {
				s.phone = jid.User
			}
			if lid := s.client.Store.GetLID(); !lid.IsEmpty() {
				s.lid = lid.ToNonAD().String()
			}
			if s.client.Store.BusinessName != "" {
				s.name = s.client.Store.BusinessName
			} else if s.client.Store.PushName != "" {
				s.name = s.client.Store.PushName
			}
		}
		phone := s.phone
		lid := s.lid
		name := s.name
		s.mu.Unlock()

		s.hub.Broadcast(SidecarEvent{
			"type":      "connection",
			"accountId": s.accountId,
			"status":    "connected",
			"phone":     phone,
			"lid":       lid,
			"name":      name,
		})

	case *events.Disconnected:
		s.mu.Lock()
		wasConnected := s.status == "connected"
		if s.status != "qr" {
			s.status = "disconnected"
		}
		s.mu.Unlock()
		if wasConnected {
			s.hub.Broadcast(SidecarEvent{
				"type":      "connection",
				"accountId": s.accountId,
				"status":    "disconnected",
				"reason":    "disconnected",
			})
		}

	case *events.StreamReplaced:
		s.mu.Lock()
		s.status = "disconnected"
		s.mu.Unlock()
		s.hub.Broadcast(SidecarEvent{
			"type":       "connection",
			"accountId":  s.accountId,
			"status":     "disconnected",
			"statusCode": 440,
			"reason":     "connectionReplaced",
		})

	case *events.StreamError:
		s.hub.Broadcast(SidecarEvent{
			"type":      "stream_error",
			"accountId": s.accountId,
			"code":      evt.Code,
		})

	case *events.LoggedOut:
		reasonStr := evt.PermanentDisconnectDescription()
		statusCode := 401
		if evt.Reason != 0 {
			statusCode = int(evt.Reason)
		}
		go func() {
			s.Close(true)
			s.hub.Broadcast(SidecarEvent{
				"type":         "connection",
				"accountId":    s.accountId,
				"status":       "logged_out",
				"statusCode":   statusCode,
				"reason":       "logged_out",
				"errorMessage": reasonStr,
			})
		}()

	case *events.Message:
		s.emitMessageEvent(evt)

	case *events.Receipt:
		ack := 0
		switch evt.Type {
		case types.ReceiptTypeDelivered:
			ack = 3 // Maps to Baileys WAMessageStatus.DELIVERY_ACK (3 -> mapped ack 2 in Node)
		case types.ReceiptTypeRead, types.ReceiptTypeReadSelf, types.ReceiptTypePlayed, types.ReceiptTypePlayedSelf:
			ack = 4 // Maps to Baileys WAMessageStatus.READ (4 -> mapped ack 3 in Node)
		case types.ReceiptTypeSender:
			ack = 2
		}
		if ack > 0 && len(evt.MessageIDs) > 0 {
			ids := make([]string, len(evt.MessageIDs))
			for i, id := range evt.MessageIDs {
				ids[i] = string(id)
			}
			s.hub.Broadcast(SidecarEvent{
				"type":       "receipt",
				"accountId":  s.accountId,
				"chatJid":    evt.Chat.ToNonAD().String(),
				"fromMe":     evt.IsFromMe,
				"messageIds": ids,
				"status":     ack,
			})
		}

	case *events.ChatPresence:
		s.hub.Broadcast(SidecarEvent{
			"type":      "presence",
			"accountId": s.accountId,
			"chatJid":   evt.Chat.ToNonAD().String(),
			"senderJid": evt.Sender.ToNonAD().String(),
			"state":     string(evt.State),
			"media":     string(evt.Media),
		})

	case *events.PushName:
		if evt.JID.IsEmpty() || evt.NewPushName == "" {
			return
		}
		pn := ""
		if !evt.JIDAlt.IsEmpty() && evt.JIDAlt.Server == types.DefaultUserServer {
			pn = evt.JIDAlt.ToNonAD().String()
		}
		s.hub.Broadcast(SidecarEvent{
			"type":      "contacts_update",
			"accountId": s.accountId,
			"contacts": []map[string]any{
				{
					"id":          evt.JID.ToNonAD().String(),
					"phoneNumber": pn,
					"notify":      evt.NewPushName,
				},
			},
		})

	case *events.Contact:
		if evt.JID.IsEmpty() {
			return
		}
		contactPayload := map[string]any{
			"id": evt.JID.ToNonAD().String(),
		}
		if evt.Action != nil {
			contactPayload["name"] = evt.Action.GetFullName()
			if evt.Action.GetLidJID() != "" {
				contactPayload["lid"] = evt.Action.GetLidJID()
			}
			if evt.Action.GetPnJID() != "" {
				contactPayload["phoneNumber"] = evt.Action.GetPnJID()
			}
		}
		s.hub.Broadcast(SidecarEvent{
			"type":      "contacts_upsert",
			"accountId": s.accountId,
			"contacts":  []map[string]any{contactPayload},
		})

	case *events.DeleteChat:
		if evt.JID.IsEmpty() {
			return
		}
		s.hub.Broadcast(SidecarEvent{
			"type":        "chats_delete",
			"accountId":   s.accountId,
			"deletedJids": []string{evt.JID.ToNonAD().String()},
		})

	case *events.LabelEdit:
		if evt.LabelID == "" || evt.Action == nil {
			return
		}
		s.hub.Broadcast(SidecarEvent{
			"type":      "label_edit",
			"accountId": s.accountId,
			"label": map[string]any{
				"id":      evt.LabelID,
				"name":    evt.Action.GetName(),
				"color":   evt.Action.GetColor(),
				"deleted": evt.Action.GetDeleted(),
			},
		})

	case *events.LabelAssociationChat:
		if evt.JID.IsEmpty() || evt.LabelID == "" || evt.Action == nil {
			return
		}
		assocType := "remove"
		if evt.Action.GetLabeled() {
			assocType = "add"
		}
		s.hub.Broadcast(SidecarEvent{
			"type":         "label_association",
			"accountId":    s.accountId,
			"chatId":       evt.JID.ToNonAD().String(),
			"labelId":      evt.LabelID,
			"assocType":    assocType,
			"fromFullSync": evt.FromFullSync,
		})

	case *events.AppStateSyncError:
		errStr := ""
		if evt.Error != nil {
			errStr = evt.Error.Error()
		}
		s.hub.Broadcast(SidecarEvent{
			"type":       "appstate_error",
			"accountId":  s.accountId,
			"collection": string(evt.Name),
			"error":      errStr,
		})

	case *events.HistorySync:
		if evt.Data == nil {
			return
		}
		raw, err := protoMarshaler.Marshal(evt.Data)
		if err != nil {
			return
		}
		var dataObj map[string]any
		if err := json.Unmarshal(raw, &dataObj); err != nil {
			return
		}
		s.hub.Broadcast(SidecarEvent{
			"type":      "history_sync",
			"accountId": s.accountId,
			"data":      dataObj,
		})

	case *events.CallOffer:
		callerPn := ""
		if evt.CallCreatorAlt.Server == types.DefaultUserServer {
			callerPn = evt.CallCreatorAlt.ToNonAD().String()
		} else if evt.From.Server == types.DefaultUserServer {
			callerPn = evt.From.ToNonAD().String()
		}
		s.hub.Broadcast(SidecarEvent{
			"type":      "call",
			"accountId": s.accountId,
			"calls": []map[string]any{
				{
					"id":       evt.CallID,
					"from":     evt.From.ToNonAD().String(),
					"callerPn": callerPn,
					"isVideo":  false,
					"status":   "offer",
				},
			},
		})

	case *events.CallAccept:
		s.hub.Broadcast(SidecarEvent{
			"type":      "call",
			"accountId": s.accountId,
			"calls": []map[string]any{
				{
					"id":     evt.CallID,
					"from":   evt.From.ToNonAD().String(),
					"status": "accept",
				},
			},
		})

	case *events.CallReject:
		s.hub.Broadcast(SidecarEvent{
			"type":      "call",
			"accountId": s.accountId,
			"calls": []map[string]any{
				{
					"id":     evt.CallID,
					"from":   evt.From.ToNonAD().String(),
					"status": "reject",
				},
			},
		})

	case *events.CallTerminate:
		s.hub.Broadcast(SidecarEvent{
			"type":      "call",
			"accountId": s.accountId,
			"calls": []map[string]any{
				{
					"id":     evt.CallID,
					"from":   evt.From.ToNonAD().String(),
					"status": "terminate",
				},
			},
		})
	}
}

func (s *AccountSession) emitMessageEvent(evt *events.Message) {
	if evt == nil {
		return
	}
	chatJID := evt.Info.Chat.ToNonAD()
	if chatJID.IsEmpty() {
		return
	}

	var targetProto *waE2E.Message = evt.Message
	if (evt.IsEdit || targetProto == nil) && evt.RawMessage != nil && evt.RawMessage.GetProtocolMessage() != nil {
		targetProto = evt.RawMessage
	}

	var msgObj any
	if targetProto != nil {
		raw, err := protoMarshaler.Marshal(targetProto)
		if err == nil {
			_ = json.Unmarshal(raw, &msgObj)
		}
	}

	altJID := evt.Info.SenderAlt
	if evt.Info.IsFromMe && !evt.Info.RecipientAlt.IsEmpty() {
		altJID = evt.Info.RecipientAlt
	}
	remoteAlt := ""
	if !altJID.IsEmpty() {
		remoteAlt = altJID.ToNonAD().String()
	}
	senderPn := ""
	if !evt.Info.SenderAlt.IsEmpty() && evt.Info.SenderAlt.Server == types.DefaultUserServer {
		senderPn = evt.Info.SenderAlt.ToNonAD().String()
	}
	participant := ""
	if evt.Info.IsGroup && !evt.Info.Sender.IsEmpty() {
		participant = evt.Info.Sender.ToNonAD().String()
	}
	verifiedName := ""
	if evt.Info.VerifiedName != nil && evt.Info.VerifiedName.Details != nil {
		verifiedName = evt.Info.VerifiedName.Details.GetVerifiedName()
	}

	upsertType := "notify"
	if evt.SourceWebMsg != nil {
		upsertType = "append"
	}

	waMsg := map[string]any{
		"key": map[string]any{
			"remoteJid":    chatJID.String(),
			"remoteJidAlt": remoteAlt,
			"fromMe":       evt.Info.IsFromMe,
			"id":           string(evt.Info.ID),
			"participant":  participant,
			"senderPn":     senderPn,
		},
		"pushName":         evt.Info.PushName,
		"verifiedBizName":  verifiedName,
		"messageTimestamp": evt.Info.Timestamp.Unix(),
		"message":          msgObj,
	}

	s.hub.Broadcast(SidecarEvent{
		"type":       "message",
		"accountId":  s.accountId,
		"upsertType": upsertType,
		"waMessage":  waMsg,
	})
}

func parseJID(raw string) (types.JID, error) {
	return types.ParseJID(raw)
}

func buildContextInfo(chatJID types.JID, ownID types.JID, quoted *quotedReq) *waE2E.ContextInfo {
	if quoted == nil || quoted.WaMessageID == "" {
		return nil
	}
	participant := chatJID.ToNonAD().String()
	if quoted.FromMe && !ownID.IsEmpty() {
		participant = ownID.ToNonAD().String()
	}
	text := quoted.Content
	if text == "" {
		text = "Pesan"
	}
	return &waE2E.ContextInfo{
		StanzaID:    proto.String(quoted.WaMessageID),
		Participant: proto.String(participant),
		QuotedMessage: &waE2E.Message{
			Conversation: proto.String(text),
		},
	}
}

func (s *AccountSession) SyncLabels(force bool) error {
	cli, err := s.getClient()
	if err != nil {
		return err
	}
	s.appStateSem.Lock()
	defer s.appStateSem.Unlock()
	ctx, cancel := context.WithTimeout(context.Background(), 25*time.Second)
	defer cancel()
	return cli.FetchAppState(ctx, appstate.WAPatchRegular, force, false)
}
