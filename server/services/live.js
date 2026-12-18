// Live updates. Every open page keeps one connection here, and when anyone
// saves a change, every other page hears about it right away and refreshes.
const clients = new Set();

export function openLiveStream(req, res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-store, no-transform',
    Connection: 'keep-alive',
    // Stops proxies from holding messages back.
    'X-Accel-Buffering': 'no',
  });
  res.write('retry: 4000\n\n');
  const client = { res, family: !!req.isFamily, id: String(req.query.client || '').slice(0, 64) };
  clients.add(client);
  // A little something every 25 seconds keeps the connection from being dropped as idle.
  const beat = setInterval(() => res.write(': still here\n\n'), 25000);
  req.on('close', () => {
    clearInterval(beat);
    clients.delete(client);
  });
}

// change: { cs, who, client, tables, people, docs }
export function broadcast(change) {
  for (const c of clients) {
    const data = {
      cs: change.cs,
      tables: change.tables,
      people: change.people,
      // Which papers changed is only told to family, since some papers are private.
      docs: c.family ? change.docs : [],
      mine: !!change.client && change.client === c.id,
      // Visitors only hear that something changed, not who changed it.
      who: c.family ? change.who : '',
    };
    try {
      c.res.write(`event: change\ndata: ${JSON.stringify(data)}\n\n`);
    } catch {
      clients.delete(c);
    }
  }
}

export const liveCount = () => clients.size;
