package main

import (
	"encoding/json"
	"log"
	"net/http"
	"sync"

	"github.com/gorilla/websocket"
)

type SidecarEvent map[string]any

type streamSubscriber struct {
	ch chan []byte
}

type EventHub struct {
	mu      sync.Mutex
	clients map[*websocket.Conn]*sync.Mutex
	streams map[*streamSubscriber]struct{}
}

func NewEventHub() *EventHub {
	return &EventHub{
		clients: make(map[*websocket.Conn]*sync.Mutex),
		streams: make(map[*streamSubscriber]struct{}),
	}
}

func (h *EventHub) AddClient(conn *websocket.Conn) {
	writeMu := &sync.Mutex{}
	h.mu.Lock()
	h.clients[conn] = writeMu
	h.mu.Unlock()

	go func() {
		defer func() {
			h.mu.Lock()
			delete(h.clients, conn)
			h.mu.Unlock()
			_ = conn.Close()
		}()
		for {
			if _, _, err := conn.ReadMessage(); err != nil {
				return
			}
		}
	}()
}

func (h *EventHub) ServeStream(w http.ResponseWriter, r *http.Request) {
	flusher, ok := w.(http.Flusher)
	if !ok {
		http.Error(w, "streaming unsupported", http.StatusInternalServerError)
		return
	}

	w.Header().Set("Content-Type", "application/x-ndjson; charset=utf-8")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write([]byte(`{"type":"stream_ready"}` + "\n"))
	flusher.Flush()

	sub := &streamSubscriber{ch: make(chan []byte, 32768)}
	h.mu.Lock()
	h.streams[sub] = struct{}{}
	h.mu.Unlock()

	defer func() {
		h.mu.Lock()
		delete(h.streams, sub)
		h.mu.Unlock()
	}()

	ctx := r.Context()
	for {
		select {
		case <-ctx.Done():
			return
		case line := <-sub.ch:
			if _, err := w.Write(line); err != nil {
				return
			}
			flusher.Flush()
		}
	}
}

func (h *EventHub) Broadcast(evt SidecarEvent) {
	var encodedLine []byte
	if raw, err := json.Marshal(evt); err == nil {
		encodedLine = append(raw, '\n')
	}

	h.mu.Lock()
	snapshot := make([]struct {
		conn *websocket.Conn
		mu   *sync.Mutex
	}, 0, len(h.clients))
	for conn, mu := range h.clients {
		snapshot = append(snapshot, struct {
			conn *websocket.Conn
			mu   *sync.Mutex
		}{conn: conn, mu: mu})
	}
	streamSnap := make([]*streamSubscriber, 0, len(h.streams))
	for s := range h.streams {
		streamSnap = append(streamSnap, s)
	}
	h.mu.Unlock()

	if len(encodedLine) > 0 {
		for _, s := range streamSnap {
			select {
			case s.ch <- encodedLine:
			default:
				log.Printf("[wa-sidecar] stream buffer full (32768); dropping event type=%v accountId=%v", evt["type"], evt["accountId"])
			}
		}
	}

	for _, item := range snapshot {
		item.mu.Lock()
		err := item.conn.WriteJSON(evt)
		item.mu.Unlock()
		if err != nil {
			h.mu.Lock()
			delete(h.clients, item.conn)
			h.mu.Unlock()
			_ = item.conn.Close()
		}
	}
}
