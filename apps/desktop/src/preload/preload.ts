import { contextBridge, ipcRenderer } from 'electron';
import { createBfBridge, type IpcRendererLike } from './bridge.js';

// Única superfície exposta: window.bf = { invoke, on }.
contextBridge.exposeInMainWorld('bf', createBfBridge(ipcRenderer as unknown as IpcRendererLike));
