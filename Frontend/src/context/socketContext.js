import { createContext, useContext } from "react";

const SocketContext = createContext({
  socket: null,
  onlineUsers: [],
  connectionStatus: "offline",
});

export const useSocketContext = () => useContext(SocketContext);

export default SocketContext;
