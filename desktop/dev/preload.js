// Preload script exposing the desktop bridge for the Dory Dev list window.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("doryDevDesktop", {
  nodes: () => ipcRenderer.invoke("dev:nodes"),
  pair: (req) => ipcRenderer.invoke("dev:pair", req),
  forget: (req) => ipcRenderer.invoke("dev:forget", req),
  api: (req) => ipcRenderer.invoke("dev:api", req),
  hub: (req) => ipcRenderer.invoke("dev:hub", req),
  open: (req) => ipcRenderer.invoke("dev:open", req),
  installed: () => ipcRenderer.invoke("dev:installed"),
  onProgress: (cb) => {
    const listener = (_e, event) => cb(event);
    ipcRenderer.on("dev:progress", listener);
    return () => ipcRenderer.removeListener("dev:progress", listener);
  },
});
