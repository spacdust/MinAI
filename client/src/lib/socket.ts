import { io, type Socket } from "socket.io-client";

let socketInstance: Socket | null = null;

/**
 * Shared Socket.IO client singleton so all pages receive real-time events
 * over a single persistent WebSocket connection.
 */
export function getSocket(): Socket {
  if (!socketInstance) {
    socketInstance = io({
      autoConnect: true,
      reconnection: true,
    });
  }
  return socketInstance;
}
