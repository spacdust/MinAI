package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"github.com/gorilla/websocket"
	"go.mau.fi/whatsmeow/store"
	waCompanionReg "go.mau.fi/whatsmeow/proto/waCompanionReg"
	"google.golang.org/protobuf/proto"
	_ "modernc.org/sqlite"
)

func main() {
	listenAddr := flag.String("listen", "127.0.0.1:0", "HTTP/WS listen address")
	dataDir := flag.String("data-dir", "./data", "Directory for whatsmeow SQLite auth DBs")
	authToken := flag.String("token", "", "Shared auth token for HTTP/WS")
	flag.Parse()

	absDataDir, err := filepath.Abs(*dataDir)
	if err != nil {
		log.Fatalf("invalid data-dir: %v", err)
	}
	if err := os.MkdirAll(absDataDir, 0o755); err != nil {
		log.Fatalf("failed to create data-dir: %v", err)
	}

	// Emulate desktop Chrome browser companion props
	store.SetOSInfo("Chrome", [3]uint32{126, 0, 0})
	store.DeviceProps.Os = proto.String("Chrome")
	store.DeviceProps.PlatformType = waCompanionReg.DeviceProps_CHROME.Enum()
	store.DeviceProps.RequireFullSync = proto.Bool(true)

	hub := NewEventHub()
	mgr := NewSessionManager(absDataDir, hub)
	handler := newSidecarHandler(mgr, hub, *authToken)

	ln, err := net.Listen("tcp", *listenAddr)
	if err != nil {
		log.Fatalf("listen error: %v", err)
	}

	srv := &http.Server{
		Handler:           handler,
		ReadHeaderTimeout: 15 * time.Second,
	}

	go func() {
		if err := srv.Serve(ln); err != nil && err != http.ErrServerClosed {
			log.Fatalf("http server error: %v", err)
		}
	}()

	readyLine, _ := json.Marshal(map[string]any{
		"event": "sidecar_ready",
		"addr":  ln.Addr().String(),
	})
	fmt.Println(string(readyLine))

	sigCh := make(chan os.Signal, 2)
	signal.Notify(sigCh, os.Interrupt, syscall.SIGTERM)
	<-sigCh

	mgr.DisconnectAll()
	_ = srv.Close()
}

func newSidecarHandler(mgr *SessionManager, hub *EventHub, authToken string) http.Handler {
	mux := http.NewServeMux()
	upgrader := websocket.Upgrader{
		CheckOrigin: func(r *http.Request) bool { return true },
	}

	withAuth := func(next http.HandlerFunc) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			if authToken != "" {
				got := r.Header.Get("X-Sidecar-Token")
				if got == "" {
					got = r.URL.Query().Get("token")
				}
				if got != authToken {
					http.Error(w, "unauthorized", http.StatusUnauthorized)
					return
				}
			}
			next(w, r)
		}
	}

	mux.HandleFunc("/health", withAuth(func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "engine": "whatsmeow"})
	}))

	mux.HandleFunc("/events", withAuth(func(w http.ResponseWriter, r *http.Request) {
		conn, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			return
		}
		hub.AddClient(conn)
	}))

	mux.HandleFunc("/events-stream", withAuth(hub.ServeStream))

	mux.HandleFunc("/accounts/", withAuth(mgr.HandleAccountHTTP))
	return mux
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

func writeError(w http.ResponseWriter, status int, err error) {
	msg := "unknown error"
	if err != nil {
		msg = strings.TrimSpace(err.Error())
	}
	writeJSON(w, status, map[string]any{"ok": false, "error": msg})
}
