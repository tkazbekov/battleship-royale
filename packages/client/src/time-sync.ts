let serverOffset = 0;

export function setServerOffset(offset: number) {
  serverOffset = offset;
}

export function getServerOffset(): number {
  return serverOffset;
}

export function estimatedServerNow(): number {
  return Date.now() + serverOffset;
}

export function performTimeSync(
  emit: (event: string, data: unknown) => void,
  onResponse: (handler: (data: { clientTime: number; serverTime: number }) => void) => void,
) {
  const t = Date.now();
  emit('time_sync', { t });

  onResponse((data) => {
    const rtt = Date.now() - data.clientTime;
    serverOffset = data.serverTime - data.clientTime - rtt / 2;
  });
}
