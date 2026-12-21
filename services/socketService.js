let ioInstance = null;

export function setSocketIO(io) {
  ioInstance = io;
}

export function getSocketIO() {
  return ioInstance;
}

export function emitToDriver(driverId, event, payload) {
  if (!ioInstance || !driverId) return;
  ioInstance.to(`driver:${driverId.toString()}`).emit(event, payload);
}

export function emitBroadcast(event, payload) {
  if (!ioInstance) return;
  ioInstance.emit(event, payload);
}
