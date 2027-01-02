import { io, type Socket } from "socket.io-client";
import { getAuthToken, getServerBaseUrl, isCrossOriginServer } from "@/lib/serverConfig";

let socketInstance: Socket | null = null;
let socketBaseUrl = "";

/**
 * Shared Socket.IO client singleton so all pages receive real-time events
 * over a single persistent WebSocket connection.
 */
export function getSocket(): Socket {
  const targetUrl = getServerBaseUrl();
  if (!socketInstance || socketBaseUrl !== targetUrl) {
    if (socketInstance) {
      socketInstance.disconnect();
      socketInstance = null;
    }
    socketBaseUrl = targetUrl;
    const token = getAuthToken();
    const opts = {
      autoConnect: true,
      reconnection: true,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 5000,
      timeout: 20_000,
      withCredentials: !isCrossOriginServer(),
      auth: token ? { token } : undefined,
    };
    socketInstance = targetUrl ? io(targetUrl, opts) : io(opts);
  }
  return socketInstance;
}

export function resetSocket(): void {
  if (socketInstance) {
    socketInstance.disconnect();
    socketInstance = null;
  }
  socketBaseUrl = "";
}
