import { parentPort, workerData } from 'node:worker_threads';

// Only the parent opens and validates the private file and loopback endpoint.
// No credential is passed in argv, the environment or any returned diagnostic.
if (import.meta.main && parentPort) {
  const { url, token, tag, payload } = workerData;
  const socket = new WebSocket(url, { redirect: "error", headers: { Authorization: `Bearer ${token}` } });
  const reply = (value) => parentPort.postMessage(value);
  socket.addEventListener('open', () => socket.send(JSON.stringify({ _tag: 'Request', id: '1', tag, payload, headers: [] })));
  socket.addEventListener('error', () => reply(null));
  socket.addEventListener('close', () => reply(null));
  socket.addEventListener('message', ({ data }) => {
    try {
      const frame = JSON.parse(data);
      if (frame._tag === 'Defect') return reply(null);
      if (frame.requestId !== '1') return;
      if (frame._tag === 'Chunk') reply(frame.values[0] ?? null);
      if (frame._tag === 'Exit') reply(frame.exit?._tag === 'Success' ? frame.exit.value : null);
    } catch {
      reply(null);
    }
  });
}
