// Ponte da bolinha de voz: recebe o estado e devolve dois cliques. Mais nada chega a esta página.
const { contextBridge, ipcRenderer } = require("electron")

contextBridge.exposeInMainWorld("jarvisWidget", Object.freeze({
  onState: (cb) => { ipcRenderer.on("jarvis:widget:state", (_event, payload) => cb(payload)) },
  toggle: () => ipcRenderer.send("jarvis:widget:toggle"),
  open: () => ipcRenderer.send("jarvis:widget:open"),
}))
