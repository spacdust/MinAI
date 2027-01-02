package main

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"strconv"
	"strings"
	"time"

	"go.mau.fi/whatsmeow"
	"go.mau.fi/whatsmeow/appstate"
	"go.mau.fi/whatsmeow/proto/waE2E"
	"go.mau.fi/whatsmeow/proto/waSyncAction"
	"go.mau.fi/whatsmeow/types"
	"google.golang.org/protobuf/encoding/protojson"
	"google.golang.org/protobuf/proto"
)

func (m *SessionManager) HandleAccountHTTP(w http.ResponseWriter, r *http.Request) {
	trimmed := strings.TrimPrefix(r.URL.Path, "/accounts/")
	parts := strings.SplitN(trimmed, "/", 2)
	if len(parts) == 0 || parts[0] == "" {
		http.NotFound(w, r)
		return
	}
	accountId, err := strconv.Atoi(parts[0])
	if err != nil || accountId <= 0 {
		writeError(w, http.StatusBadRequest, fmt.Errorf("invalid accountId"))
		return
	}
	action := ""
	if len(parts) > 1 {
		action = parts[1]
	}

	s := m.getOrCreate(accountId)

	switch {
	case r.Method == http.MethodGet && action == "status":
		writeJSON(w, http.StatusOK, s.Snapshot())

	case r.Method == http.MethodPost && action == "connect":
		var req struct {
			SyncFullHistory bool `json:"syncFullHistory"`
			ForceRestart    bool `json:"forceRestart"`
		}
		_ = json.NewDecoder(r.Body).Decode(&req)
		if err := s.Connect(req.SyncFullHistory, req.ForceRestart); err != nil {
			writeError(w, http.StatusInternalServerError, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "state": s.Snapshot()})

	case r.Method == http.MethodPost && action == "disconnect":
		s.Close(false)
		writeJSON(w, http.StatusOK, map[string]any{"ok": true})

	case r.Method == http.MethodPost && action == "logout":
		var req struct {
			ClearStore bool `json:"clearStore"`
		}
		req.ClearStore = true
		_ = json.NewDecoder(r.Body).Decode(&req)
		if err := s.Logout(req.ClearStore); err != nil {
			writeError(w, http.StatusInternalServerError, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true})

	case r.Method == http.MethodPost && action == "pair":
		var req struct {
			Phone string `json:"phone"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.Phone == "" {
			writeError(w, http.StatusBadRequest, fmt.Errorf("phone required"))
			return
		}
		cli, err := s.getClient()
		if err != nil {
			writeError(w, http.StatusBadRequest, err)
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
		defer cancel()
		code, err := cli.PairPhone(ctx, req.Phone, true, whatsmeow.PairClientChrome, "Chrome (Linux)")
		if err != nil {
			writeError(w, http.StatusBadRequest, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "code": code})

	case r.Method == http.MethodPost && action == "send-text":
		s.handleSendText(w, r)

	case r.Method == http.MethodPost && action == "send-media":
		s.handleSendMedia(w, r)

	case r.Method == http.MethodPost && action == "send-location":
		s.handleSendLocation(w, r)

	case r.Method == http.MethodPost && action == "send-reaction":
		s.handleSendReaction(w, r)

	case r.Method == http.MethodPost && action == "edit-message":
		s.handleEditMessage(w, r)

	case r.Method == http.MethodPost && action == "delete-message":
		s.handleDeleteMessage(w, r)

	case r.Method == http.MethodPost && action == "presence":
		s.handlePresence(w, r)

	case r.Method == http.MethodPost && action == "download-media":
		s.handleDownloadMedia(w, r)

	case r.Method == http.MethodGet && action == "profile-picture":
		s.handleProfilePicture(w, r)

	case r.Method == http.MethodGet && action == "groups":
		s.handleGroups(w, r)

	case r.Method == http.MethodGet && action == "group-metadata":
		s.handleGroupMetadata(w, r)

	case r.Method == http.MethodPost && action == "resolve-jid":
		s.handleResolveJid(w, r)

	case r.Method == http.MethodPost && action == "contact":
		s.handleContact(w, r)

	case r.Method == http.MethodPost && action == "labels/resync":
		var req struct {
			Force  bool   `json:"force"`
			SyncID string `json:"syncId"`
		}
		_ = json.NewDecoder(r.Body).Decode(&req)
		if err := s.SyncLabels(req.Force); err != nil {
			writeError(w, http.StatusBadRequest, err)
			return
		}
		if req.SyncID != "" {
			s.hub.Broadcast(SidecarEvent{
				"type":      "resync_complete",
				"accountId": s.accountId,
				"syncId":    req.SyncID,
			})
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "syncId": req.SyncID})

	case r.Method == http.MethodPost && action == "labels/edit":
		s.handleLabelEdit(w, r)

	case r.Method == http.MethodPost && action == "labels/chat":
		s.handleLabelChat(w, r)

	case r.Method == http.MethodPost && action == "history/fetch":
		s.handleHistoryFetch(w, r)

	default:
		http.NotFound(w, r)
	}
}

type quotedReq struct {
	WaMessageID string `json:"waMessageId"`
	FromMe      bool   `json:"fromMe"`
	Content     string `json:"content"`
}

func (s *AccountSession) handleSendText(w http.ResponseWriter, r *http.Request) {
	var req struct {
		JID       string     `json:"jid"`
		Text      string     `json:"text"`
		MessageID string     `json:"messageId"`
		Quoted    *quotedReq `json:"quoted"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	cli, err := s.getClient()
	if err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	toJID, err := parseJID(req.JID)
	if err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}

	var msg *waE2E.Message
	if ctxInfo := buildContextInfo(toJID, cli.Store.GetJID(), req.Quoted); ctxInfo != nil {
		msg = &waE2E.Message{
			ExtendedTextMessage: &waE2E.ExtendedTextMessage{
				Text:        proto.String(req.Text),
				ContextInfo: ctxInfo,
			},
		}
	} else {
		msg = &waE2E.Message{
			Conversation: proto.String(req.Text),
		}
	}

	msgID := types.MessageID(req.MessageID)
	if msgID == "" {
		msgID = cli.GenerateMessageID()
	}

	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()
	resp, err := cli.SendMessage(ctx, toJID, msg, whatsmeow.SendRequestExtra{ID: msgID})
	if err != nil {
		writeError(w, http.StatusBadGateway, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":        true,
		"messageId": string(resp.ID),
		"timestamp": resp.Timestamp.UnixMilli(),
	})
}

func (s *AccountSession) handleSendMedia(w http.ResponseWriter, r *http.Request) {
	var req struct {
		JID        string     `json:"jid"`
		Kind       string     `json:"kind"` // image | video | audio | document
		DataBase64 string     `json:"dataBase64"`
		FilePath   string     `json:"filePath"`
		MimeType   string     `json:"mimeType"`
		FileName   string     `json:"fileName"`
		Caption    string     `json:"caption"`
		PTT        bool       `json:"ptt"`
		MessageID  string     `json:"messageId"`
		Quoted     *quotedReq `json:"quoted"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	cli, err := s.getClient()
	if err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	toJID, err := parseJID(req.JID)
	if err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}

	var rawBytes []byte
	if req.FilePath != "" {
		rawBytes, err = os.ReadFile(req.FilePath)
		if err != nil {
			writeError(w, http.StatusBadRequest, err)
			return
		}
	} else {
		rawBytes, err = base64.StdEncoding.DecodeString(req.DataBase64)
		if err != nil {
			writeError(w, http.StatusBadRequest, err)
			return
		}
	}

	ctxInfo := buildContextInfo(toJID, cli.Store.GetJID(), req.Quoted)
	var mediaType whatsmeow.MediaType
	switch req.Kind {
	case "image":
		mediaType = whatsmeow.MediaImage
	case "video":
		mediaType = whatsmeow.MediaVideo
	case "audio":
		mediaType = whatsmeow.MediaAudio
	default:
		mediaType = whatsmeow.MediaDocument
	}

	ctx, cancel := context.WithTimeout(r.Context(), 60*time.Second)
	defer cancel()
	up, err := cli.Upload(ctx, rawBytes, mediaType)
	if err != nil {
		writeError(w, http.StatusBadGateway, err)
		return
	}

	var msg *waE2E.Message
	var capPtr *string
	if strings.TrimSpace(req.Caption) != "" {
		c := strings.TrimSpace(req.Caption)
		capPtr = &c
	}

	switch req.Kind {
	case "image":
		mime := req.MimeType
		if mime == "" {
			mime = http.DetectContentType(rawBytes)
		}
		msg = &waE2E.Message{
			ImageMessage: &waE2E.ImageMessage{
				URL:           proto.String(up.URL),
				DirectPath:    proto.String(up.DirectPath),
				MediaKey:      up.MediaKey,
				Mimetype:      proto.String(mime),
				FileEncSHA256: up.FileEncSHA256,
				FileSHA256:    up.FileSHA256,
				FileLength:    proto.Uint64(uint64(len(rawBytes))),
				Caption:       capPtr,
				ContextInfo:   ctxInfo,
			},
		}
	case "video":
		mime := req.MimeType
		if mime == "" {
			mime = "video/mp4"
		}
		msg = &waE2E.Message{
			VideoMessage: &waE2E.VideoMessage{
				URL:           proto.String(up.URL),
				DirectPath:    proto.String(up.DirectPath),
				MediaKey:      up.MediaKey,
				Mimetype:      proto.String(mime),
				FileEncSHA256: up.FileEncSHA256,
				FileSHA256:    up.FileSHA256,
				FileLength:    proto.Uint64(uint64(len(rawBytes))),
				Caption:       capPtr,
				ContextInfo:   ctxInfo,
			},
		}
	case "audio":
		mime := req.MimeType
		if mime == "" {
			mime = "audio/ogg; codecs=opus"
		}
		msg = &waE2E.Message{
			AudioMessage: &waE2E.AudioMessage{
				URL:           proto.String(up.URL),
				DirectPath:    proto.String(up.DirectPath),
				MediaKey:      up.MediaKey,
				Mimetype:      proto.String(mime),
				FileEncSHA256: up.FileEncSHA256,
				FileSHA256:    up.FileSHA256,
				FileLength:    proto.Uint64(uint64(len(rawBytes))),
				PTT:           proto.Bool(req.PTT),
				ContextInfo:   ctxInfo,
			},
		}
	default:
		mime := req.MimeType
		if mime == "" {
			mime = "application/octet-stream"
		}
		fname := req.FileName
		if fname == "" {
			fname = "dokumen"
		}
		msg = &waE2E.Message{
			DocumentMessage: &waE2E.DocumentMessage{
				URL:           proto.String(up.URL),
				DirectPath:    proto.String(up.DirectPath),
				MediaKey:      up.MediaKey,
				Mimetype:      proto.String(mime),
				FileName:      proto.String(fname),
				Title:         proto.String(fname),
				FileEncSHA256: up.FileEncSHA256,
				FileSHA256:    up.FileSHA256,
				FileLength:    proto.Uint64(uint64(len(rawBytes))),
				Caption:       capPtr,
				ContextInfo:   ctxInfo,
			},
		}
	}

	msgID := types.MessageID(req.MessageID)
	if msgID == "" {
		msgID = cli.GenerateMessageID()
	}
	resp, err := cli.SendMessage(ctx, toJID, msg, whatsmeow.SendRequestExtra{ID: msgID})
	if err != nil {
		writeError(w, http.StatusBadGateway, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":        true,
		"messageId": string(resp.ID),
		"timestamp": resp.Timestamp.UnixMilli(),
	})
}

func (s *AccountSession) handleSendLocation(w http.ResponseWriter, r *http.Request) {
	var req struct {
		JID       string     `json:"jid"`
		Latitude  float64    `json:"latitude"`
		Longitude float64    `json:"longitude"`
		Name      string     `json:"name"`
		Address   string     `json:"address"`
		MessageID string     `json:"messageId"`
		Quoted    *quotedReq `json:"quoted"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	cli, err := s.getClient()
	if err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	toJID, err := parseJID(req.JID)
	if err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}

	loc := &waE2E.LocationMessage{
		DegreesLatitude:  proto.Float64(req.Latitude),
		DegreesLongitude: proto.Float64(req.Longitude),
		ContextInfo:      buildContextInfo(toJID, cli.Store.GetJID(), req.Quoted),
	}
	if strings.TrimSpace(req.Name) != "" {
		loc.Name = proto.String(strings.TrimSpace(req.Name))
	}
	if strings.TrimSpace(req.Address) != "" {
		loc.Address = proto.String(strings.TrimSpace(req.Address))
	}

	msgID := types.MessageID(req.MessageID)
	if msgID == "" {
		msgID = cli.GenerateMessageID()
	}
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()
	resp, err := cli.SendMessage(ctx, toJID, &waE2E.Message{LocationMessage: loc}, whatsmeow.SendRequestExtra{ID: msgID})
	if err != nil {
		writeError(w, http.StatusBadGateway, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "messageId": string(resp.ID)})
}

func (s *AccountSession) handleSendReaction(w http.ResponseWriter, r *http.Request) {
	var req struct {
		JID          string `json:"jid"`
		TargetID     string `json:"targetId"`
		TargetFromMe bool   `json:"targetFromMe"`
		Emoji        string `json:"emoji"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	cli, err := s.getClient()
	if err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	chatJID, err := parseJID(req.JID)
	if err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	senderJID := chatJID
	if req.TargetFromMe {
		senderJID = cli.Store.GetJID().ToNonAD()
	}
	msg := cli.BuildReaction(chatJID, senderJID, types.MessageID(req.TargetID), req.Emoji)
	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()
	if _, err := cli.SendMessage(ctx, chatJID, msg); err != nil {
		writeError(w, http.StatusBadGateway, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *AccountSession) handleEditMessage(w http.ResponseWriter, r *http.Request) {
	var req struct {
		JID       string `json:"jid"`
		MessageID string `json:"messageId"`
		NewText   string `json:"newText"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	cli, err := s.getClient()
	if err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	chatJID, err := parseJID(req.JID)
	if err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	editMsg := cli.BuildEdit(chatJID, types.MessageID(req.MessageID), &waE2E.Message{
		Conversation: proto.String(req.NewText),
	})
	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()
	if _, err := cli.SendMessage(ctx, chatJID, editMsg); err != nil {
		writeError(w, http.StatusBadGateway, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *AccountSession) handleDeleteMessage(w http.ResponseWriter, r *http.Request) {
	var req struct {
		JID       string `json:"jid"`
		MessageID string `json:"messageId"`
		FromMe    bool   `json:"fromMe"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	cli, err := s.getClient()
	if err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	chatJID, err := parseJID(req.JID)
	if err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	senderJID := chatJID
	if req.FromMe {
		senderJID = types.EmptyJID
	}
	revokeMsg := cli.BuildRevoke(chatJID, senderJID, types.MessageID(req.MessageID))
	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()
	if _, err := cli.SendMessage(ctx, chatJID, revokeMsg); err != nil {
		writeError(w, http.StatusBadGateway, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *AccountSession) handlePresence(w http.ResponseWriter, r *http.Request) {
	var req struct {
		JID   string `json:"jid"`
		State string `json:"state"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	cli, err := s.getClient()
	if err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	chatJID, err := parseJID(req.JID)
	if err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	state := types.ChatPresenceComposing
	if req.State == "paused" {
		state = types.ChatPresencePaused
	}
	ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
	defer cancel()
	if err := cli.SendChatPresence(ctx, chatJID, state, types.ChatPresenceMediaText); err != nil {
		writeError(w, http.StatusBadGateway, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *AccountSession) handleDownloadMedia(w http.ResponseWriter, r *http.Request) {
	var req struct {
		RawMessage json.RawMessage `json:"rawMessage"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	cli, err := s.getClient()
	if err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	var pbMsg waE2E.Message
	if err := (protojson.UnmarshalOptions{DiscardUnknown: true}).Unmarshal(req.RawMessage, &pbMsg); err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()
	data, err := cli.DownloadAny(ctx, &pbMsg)
	if err != nil {
		writeError(w, http.StatusBadGateway, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":         true,
		"dataBase64": base64.StdEncoding.EncodeToString(data),
	})
}

func (s *AccountSession) handleProfilePicture(w http.ResponseWriter, r *http.Request) {
	rawJid := r.URL.Query().Get("jid")
	if rawJid == "" {
		writeError(w, http.StatusBadRequest, fmt.Errorf("jid required"))
		return
	}
	cli, err := s.getClient()
	if err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	jid, err := parseJID(rawJid)
	if err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
	defer cancel()
	pic, err := cli.GetProfilePictureInfo(ctx, jid, &whatsmeow.GetProfilePictureParams{Preview: true})
	if err != nil {
		errMsg := err.Error()
		status := 500
		if errors.Is(err, whatsmeow.ErrProfilePictureNotSet) || strings.Contains(errMsg, "404") || strings.Contains(errMsg, "item-not-found") {
			status = 404
		} else if errors.Is(err, whatsmeow.ErrProfilePictureUnauthorized) || strings.Contains(errMsg, "401") || strings.Contains(errMsg, "not-authorized") {
			status = 401
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": false, "url": nil, "statusCode": status, "error": errMsg})
		return
	}
	url := ""
	if pic != nil {
		url = pic.URL
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "url": url})
}

func mapGroupInfo(g *types.GroupInfo) map[string]any {
	participants := make([]map[string]any, 0, len(g.Participants))
	for _, p := range g.Participants {
		pn := ""
		if !p.PhoneNumber.IsEmpty() {
			pn = p.PhoneNumber.ToNonAD().String()
		}
		lid := ""
		if !p.LID.IsEmpty() {
			lid = p.LID.ToNonAD().String()
		}
		participants = append(participants, map[string]any{
			"id":          p.JID.ToNonAD().String(),
			"lid":         lid,
			"phoneNumber": pn,
			"name":        p.DisplayName,
			"notify":      p.DisplayName,
		})
	}
	return map[string]any{
		"id":             g.JID.String(),
		"subject":        g.Name,
		"addressingMode": string(g.AddressingMode),
		"participants":   participants,
	}
}

func (s *AccountSession) handleGroups(w http.ResponseWriter, r *http.Request) {
	cli, err := s.getClient()
	if err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()
	groups, err := cli.GetJoinedGroups(ctx)
	if err != nil {
		writeError(w, http.StatusBadGateway, err)
		return
	}
	result := make(map[string]any, len(groups))
	for _, g := range groups {
		if g != nil {
			result[g.JID.String()] = mapGroupInfo(g)
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "groups": result})
}

func (s *AccountSession) handleGroupMetadata(w http.ResponseWriter, r *http.Request) {
	rawJid := r.URL.Query().Get("jid")
	if rawJid == "" {
		writeError(w, http.StatusBadRequest, fmt.Errorf("jid required"))
		return
	}
	cli, err := s.getClient()
	if err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	jid, err := parseJID(rawJid)
	if err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	g, err := cli.GetGroupInfo(ctx, jid)
	if err != nil {
		writeError(w, http.StatusBadGateway, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "group": mapGroupInfo(g)})
}

func (s *AccountSession) handleResolveJid(w http.ResponseWriter, r *http.Request) {
	var req struct {
		JID  string `json:"jid"`
		Mode string `json:"mode"` // lid_for_pn | pn_for_lid
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	cli, err := s.getClient()
	if err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	jid, err := parseJID(req.JID)
	if err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
	defer cancel()
	var resolved types.JID
	if req.Mode == "pn_for_lid" {
		resolved, _ = cli.Store.LIDs.GetPNForLID(ctx, jid)
	} else {
		resolved, _ = cli.Store.LIDs.GetLIDForPN(ctx, jid)
	}
	resolvedStr := ""
	if !resolved.IsEmpty() {
		resolvedStr = resolved.ToNonAD().String()
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "resolvedJid": resolvedStr})
}

func (s *AccountSession) handleContact(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Action                   string `json:"action"` // upsert | remove
		TargetJID                string `json:"targetJid"`
		FullName                 string `json:"fullName"`
		FirstName                string `json:"firstName"`
		SaveOnPrimaryAddressbook bool   `json:"saveOnPrimaryAddressbook"`
		LidJID                   string `json:"lidJid"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	cli, err := s.getClient()
	if err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	targetJID, err := parseJID(req.TargetJID)
	if err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}

	var action *waSyncAction.ContactAction
	if req.Action == "remove" {
		action = &waSyncAction.ContactAction{
			SaveOnPrimaryAddressbook: proto.Bool(false),
		}
	} else {
		first := req.FirstName
		if first == "" {
			first = req.FullName
		}
		action = &waSyncAction.ContactAction{
			FullName:                 proto.String(req.FullName),
			FirstName:                proto.String(first),
			SaveOnPrimaryAddressbook: proto.Bool(req.SaveOnPrimaryAddressbook),
		}
		if req.LidJID != "" {
			action.LidJID = proto.String(req.LidJID)
		}
	}

	patch := appstate.PatchInfo{
		Type: appstate.WAPatchCriticalUnblockLow,
		Mutations: []appstate.MutationInfo{
			{
				Index:   []string{appstate.IndexContact, targetJID.ToNonAD().String()},
				Version: 2,
				Value: &waSyncAction.SyncActionValue{
					Timestamp:     proto.Int64(time.Now().UnixMilli()),
					ContactAction: action,
				},
			},
		},
	}

	s.appStateSem.Lock()
	defer s.appStateSem.Unlock()
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	if err := cli.SendAppState(ctx, patch); err != nil {
		writeError(w, http.StatusBadGateway, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *AccountSession) handleLabelEdit(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ID      string `json:"id"`
		Name    string `json:"name"`
		Color   int32  `json:"color"`
		Deleted bool   `json:"deleted"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	cli, err := s.getClient()
	if err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	s.appStateSem.Lock()
	defer s.appStateSem.Unlock()
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	if err := cli.SendAppState(ctx, appstate.BuildLabelEdit(req.ID, req.Name, req.Color, req.Deleted)); err != nil {
		writeError(w, http.StatusBadGateway, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *AccountSession) handleLabelChat(w http.ResponseWriter, r *http.Request) {
	var req struct {
		JID     string `json:"jid"`
		LabelID string `json:"labelId"`
		Labeled bool   `json:"labeled"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	cli, err := s.getClient()
	if err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	chatJID, err := parseJID(req.JID)
	if err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	s.appStateSem.Lock()
	defer s.appStateSem.Unlock()
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	if err := cli.SendAppState(ctx, appstate.BuildLabelChat(chatJID.ToNonAD(), req.LabelID, req.Labeled)); err != nil {
		writeError(w, http.StatusBadGateway, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *AccountSession) handleHistoryFetch(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ChatJID     string `json:"chatJid"`
		FromMe      bool   `json:"fromMe"`
		MessageID   string `json:"messageId"`
		TimestampMs int64  `json:"timestampMs"`
		Count       int    `json:"count"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	cli, err := s.getClient()
	if err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	chatJID, err := parseJID(req.ChatJID)
	if err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	ts := time.Now()
	if req.TimestampMs > 0 {
		ts = time.UnixMilli(req.TimestampMs)
	}
	msg := cli.BuildHistorySyncRequest(&types.MessageInfo{
		MessageSource: types.MessageSource{
			Chat:     chatJID.ToNonAD(),
			IsFromMe: req.FromMe,
		},
		ID:        types.MessageID(req.MessageID),
		Timestamp: ts,
	}, req.Count)

	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	if _, err := cli.SendPeerMessage(ctx, msg); err != nil {
		writeError(w, http.StatusBadGateway, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}
