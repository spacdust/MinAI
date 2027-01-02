package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"go.mau.fi/whatsmeow/proto/waCommon"
	"go.mau.fi/whatsmeow/proto/waE2E"
	"go.mau.fi/whatsmeow/proto/waHistorySync"
	"go.mau.fi/whatsmeow/proto/waWeb"
	"google.golang.org/protobuf/proto"
)

func TestSidecarHTTPAuthAndStatus(t *testing.T) {
	tmpDir := t.TempDir()
	hub := NewEventHub()
	mgr := NewSessionManager(tmpDir, hub)
	defer mgr.DisconnectAll()

	srv := httptest.NewServer(newSidecarHandler(mgr, hub, "secret-token"))
	defer srv.Close()

	// Unauthenticated request should fail 401
	resp, err := http.Get(srv.URL + "/health")
	if err != nil {
		t.Fatalf("health GET failed: %v", err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 without token, got %d", resp.StatusCode)
	}

	// Authenticated /health
	req, _ := http.NewRequest(http.MethodGet, srv.URL+"/health", nil)
	req.Header.Set("X-Sidecar-Token", "secret-token")
	resp, err = http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("auth health GET failed: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 with token, got %d", resp.StatusCode)
	}
	var healthPayload map[string]any
	if err := json.NewDecoder(resp.Body).Decode(&healthPayload); err != nil {
		t.Fatalf("decode health failed: %v", err)
	}
	if healthPayload["engine"] != "whatsmeow" || healthPayload["ok"] != true {
		t.Fatalf("unexpected health payload: %#v", healthPayload)
	}

	// Authenticated /accounts/2/status
	statusReq, _ := http.NewRequest(http.MethodGet, srv.URL+"/accounts/2/status", nil)
	statusReq.Header.Set("X-Sidecar-Token", "secret-token")
	statusResp, err := http.DefaultClient.Do(statusReq)
	if err != nil {
		t.Fatalf("status GET failed: %v", err)
	}
	defer statusResp.Body.Close()
	if statusResp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 status, got %d", statusResp.StatusCode)
	}
	var snapshot map[string]any
	if err := json.NewDecoder(statusResp.Body).Decode(&snapshot); err != nil {
		t.Fatalf("decode status failed: %v", err)
	}
	if int(snapshot["accountId"].(float64)) != 2 || snapshot["status"] != "disconnected" || snapshot["connected"] != false {
		t.Fatalf("unexpected account snapshot: %#v", snapshot)
	}
}

func TestEventHubWebSocketBroadcast(t *testing.T) {
	tmpDir := t.TempDir()
	hub := NewEventHub()
	mgr := NewSessionManager(tmpDir, hub)
	defer mgr.DisconnectAll()

	srv := httptest.NewServer(newSidecarHandler(mgr, hub, "ws-secret"))
	defer srv.Close()

	wsURL := "ws" + strings.TrimPrefix(srv.URL, "http") + "/events?token=ws-secret"
	conn, _, err := websocket.DefaultDialer.Dial(wsURL, nil)
	if err != nil {
		t.Fatalf("websocket dial failed: %v", err)
	}
	defer conn.Close()

	time.Sleep(30 * time.Millisecond)
	hub.Broadcast(SidecarEvent{
		"type":      "connection",
		"accountId": 1,
		"status":    "connected",
		"phone":     "628123456789",
	})

	_ = conn.SetReadDeadline(time.Now().Add(2 * time.Second))
	var received map[string]any
	if err := conn.ReadJSON(&received); err != nil {
		t.Fatalf("websocket read failed: %v", err)
	}
	if received["type"] != "connection" || received["status"] != "connected" {
		t.Fatalf("unexpected websocket event: %#v", received)
	}
}

func TestProtojsonMessageAndHistorySyncShapes(t *testing.T) {
	msg := &waE2E.Message{
		ImageMessage: &waE2E.ImageMessage{
			URL:        proto.String("https://mmg.whatsapp.net/d/f/test"),
			Mimetype:   proto.String("image/jpeg"),
			Caption:    proto.String("Durian Montong"),
			FileLength: proto.Uint64(12345),
			ContextInfo: &waE2E.ContextInfo{
				StanzaID:     proto.String("QUOTED_1"),
				MentionedJID: []string{"628111@s.whatsapp.net"},
				ExternalAdReply: &waE2E.ContextInfo_ExternalAdReplyInfo{
					Title:     proto.String("Promo Durian"),
					SourceURL: proto.String("https://fb.me/ad1"),
				},
			},
		},
		AudioMessage: &waE2E.AudioMessage{
			PTT:      proto.Bool(true),
			Mimetype: proto.String("audio/ogg; codecs=opus"),
		},
	}

	raw, err := protoMarshaler.Marshal(msg)
	if err != nil {
		t.Fatalf("protojson marshal message failed: %v", err)
	}
	var parsed map[string]any
	if err := json.Unmarshal(raw, &parsed); err != nil {
		t.Fatalf("json unmarshal failed: %v", err)
	}
	imgMap := parsed["imageMessage"].(map[string]any)
	if imgMap["caption"] != "Durian Montong" || imgMap["mimetype"] != "image/jpeg" {
		t.Fatalf("unexpected imageMessage fields: %#v", imgMap)
	}

	hist := &waHistorySync.HistorySync{
		SyncType: waHistorySync.HistorySync_RECENT.Enum(),
		Progress: proto.Uint32(100),
		Conversations: []*waHistorySync.Conversation{
			{
				ID:                    proto.String("628123456@s.whatsapp.net"),
				Name:                  proto.String("Budi"),
				ConversationTimestamp: proto.Uint64(1735000000),
				Messages: []*waHistorySync.HistorySyncMsg{
					{
						Message: &waWeb.WebMessageInfo{
							Key: &waCommon.MessageKey{
								RemoteJID: proto.String("628123456@s.whatsapp.net"),
								FromMe:    proto.Bool(false),
								ID:        proto.String("HIST_1"),
							},
							Message: msg,
						},
					},
				},
			},
		},
		Pushnames: []*waHistorySync.Pushname{
			{
				ID:       proto.String("628123456@s.whatsapp.net"),
				Pushname: proto.String("Budi"),
			},
		},
	}
	rawHist, err := protoMarshaler.Marshal(hist)
	if err != nil {
		t.Fatalf("protojson marshal historySync failed: %v", err)
	}
	var histMap map[string]any
	if err := json.Unmarshal(rawHist, &histMap); err != nil {
		t.Fatalf("json unmarshal history failed: %v", err)
	}
	if int(histMap["syncType"].(float64)) != 3 {
		t.Fatalf("expected numeric syncType=3, got %v", histMap["syncType"])
	}
}

func TestEventHubStreamBroadcast(t *testing.T) {
	tmpDir := t.TempDir()
	hub := NewEventHub()
	mgr := NewSessionManager(tmpDir, hub)
	defer mgr.DisconnectAll()

	srv := httptest.NewServer(newSidecarHandler(mgr, hub, "stream-secret"))
	defer srv.Close()

	req, _ := http.NewRequest(http.MethodGet, srv.URL+"/events-stream", nil)
	req.Header.Set("X-Sidecar-Token", "stream-secret")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("stream GET failed: %v", err)
	}
	defer resp.Body.Close()

	dec := json.NewDecoder(resp.Body)
	var first map[string]any
	if err := dec.Decode(&first); err != nil {
		t.Fatalf("decode stream_ready failed: %v", err)
	}
	if first["type"] != "stream_ready" {
		t.Fatalf("expected stream_ready, got %#v", first)
	}

	hub.Broadcast(SidecarEvent{
		"type":      "label_edit",
		"accountId": 1,
		"label":     map[string]any{"id": "10", "name": "Order baru"},
	})

	var second map[string]any
	if err := dec.Decode(&second); err != nil {
		t.Fatalf("decode label_edit failed: %v", err)
	}
	if second["type"] != "label_edit" {
		t.Fatalf("expected label_edit, got %#v", second)
	}
}

func TestEventHubBurstAndResyncMarkerFIFO(t *testing.T) {
	tmpDir := t.TempDir()
	hub := NewEventHub()
	mgr := NewSessionManager(tmpDir, hub)
	defer mgr.DisconnectAll()

	srv := httptest.NewServer(newSidecarHandler(mgr, hub, "burst-secret"))
	defer srv.Close()

	req, _ := http.NewRequest(http.MethodGet, srv.URL+"/events-stream", nil)
	req.Header.Set("X-Sidecar-Token", "burst-secret")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("stream GET failed: %v", err)
	}
	defer resp.Body.Close()

	dec := json.NewDecoder(resp.Body)
	var ready map[string]any
	if err := dec.Decode(&ready); err != nil || ready["type"] != "stream_ready" {
		t.Fatalf("expected stream_ready, got %#v (err=%v)", ready, err)
	}

	const totalBurst = 5500
	for i := 0; i < totalBurst; i++ {
		hub.Broadcast(SidecarEvent{
			"type":      "label_association",
			"accountId": 2,
			"seq":       i,
		})
	}
	hub.Broadcast(SidecarEvent{
		"type":      "resync_complete",
		"accountId": 2,
		"syncId":    "sync-fifo-1",
	})

	for i := 0; i < totalBurst; i++ {
		var evt map[string]any
		if err := dec.Decode(&evt); err != nil {
			t.Fatalf("decode burst event %d failed: %v", i, err)
		}
		if evt["type"] != "label_association" || int(evt["seq"].(float64)) != i {
			t.Fatalf("out-of-order or dropped burst event at %d: %#v", i, evt)
		}
	}

	var marker map[string]any
	if err := dec.Decode(&marker); err != nil {
		t.Fatalf("decode resync_complete marker failed: %v", err)
	}
	if marker["type"] != "resync_complete" || marker["syncId"] != "sync-fifo-1" {
		t.Fatalf("expected resync_complete marker at end of stream, got %#v", marker)
	}
}
