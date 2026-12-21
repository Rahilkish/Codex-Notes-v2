// In-memory stand-in for the Supabase client, mimicking the SQL guard trigger (older updated_at never
// overwrites newer), per-user isolation (RLS) and storage semantics. Used only by tests.
export class FakeServer {
  constructor() { this.rows = new Map(); this.files = new Map(); this.online = true; this.users = new Map(); this.clock = 1_000_000; this.calls = []; }
  tick() { return new Date(Date.UTC(2026, 0, 1) + (this.clock += 7)).toISOString().replace('Z', '+00:00'); }
  client(email) {
    const server = this;
    let user = null;
    const user_of = e => { if (!server.users.has(e)) server.users.set(e, { id: `uid-${e}`, email: e }); return server.users.get(e); };
    let listener = null;
    const fail = () => ({ message: 'Failed to fetch' });
    return {
      auth: {
        async getSession() { return { data: { session: user ? { user, access_token: 'x' } : null } }; },
        onAuthStateChange(cb) { listener = cb; return { data: { subscription: { unsubscribe() {} } } }; },
        async signInWithOtp({ email, options }) {
          if (!server.online) return { error: fail() };
          if (options && options.shouldCreateUser === false && !server.users.has(email)) return { error: { message: 'Signups not allowed for otp', status: 422 } };
          return { error: null };
        },
        async verifyOtp({ email, token }) {
          if (token !== '123456') return { data: {}, error: { message: 'Token has expired or is invalid' } };
          user = user_of(email); const session = { user, access_token: 'x' };
          if (listener) listener('SIGNED_IN', session);
          return { data: { session }, error: null };
        },
        async signOut() { user = null; if (listener) listener('SIGNED_OUT', null); return { error: null }; },
        async refreshSession() { return { data: { session: user ? { user } : null }, error: user ? null : { message: 'no session' } }; },
        _signInDirect(e) { user = user_of(e); },
      },
      from(table) {
        if (table !== 'records') throw new Error('unknown table');
        return new Query(server, () => user, fail);
      },
      storage: {
        from(bucket) {
          const key = p => `${bucket}/${p}`;
          const allowed = p => user && p.split('/')[0] === user.id;   // storage RLS: first folder = auth.uid()
          return {
            async upload(path, blob, opts) {
              if (!server.online) return { error: fail() };
              if (!allowed(path)) return { error: { message: 'new row violates row-level security policy', statusCode: '403' } };
              if (server.files.has(key(path)) && !(opts && opts.upsert)) return { error: { message: 'The resource already exists', statusCode: '409' } };
              server.files.set(key(path), blob); server.calls.push(['upload', path]); return { data: { path }, error: null };
            },
            async download(path) {
              if (!server.online) return { data: null, error: fail() };
              if (!allowed(path) || !server.files.has(key(path))) return { data: null, error: { message: 'Object not found' } };
              return { data: server.files.get(key(path)), error: null };
            },
            async remove(paths) { for (const p of paths) if (allowed(p)) server.files.delete(key(p)); return { data: [], error: null }; },
          };
        },
      },
    };
  }
}

class Query {
  constructor(server, getUser, fail) { Object.assign(this, { server, getUser, fail, op: 'select', filters: [], orders: [], rng: null, upsertRows: null, returning: false }); }
  select() { if (this.op === 'upsert') this.returning = true; return this; }
  order(col, { ascending = true } = {}) { this.orders.push([col, ascending]); return this; }
  range(a, b) { this.rng = [a, b]; return this; }
  gte(col, v) { this.filters.push(r => Date.parse(r[col]) >= Date.parse(v)); return this; }
  in(col, vals) { this.filters.push(r => vals.includes(r[col])); return this; }
  upsert(rows) { this.op = 'upsert'; this.upsertRows = rows; return this; }
  then(res, rej) { return this.run().then(res, rej); }
  async run() {
    const { server } = this; const user = this.getUser();
    if (!server.online) return { data: null, error: this.fail() };
    if (!user) return { data: null, error: { message: 'JWT expired', status: 401 } };
    if (this.op === 'upsert') {
      const out = [];
      for (const r of this.upsertRows) {
        if (r.user_id !== user.id) return { data: null, error: { message: 'new row violates row-level security policy', code: '42501', status: 403 } };
        const k = `${r.user_id}:${r.id}`; const old = server.rows.get(k);
        if (old && Date.parse(r.updated_at) < Date.parse(old.updated_at)) continue;      // trigger returns NULL
        const row = { ...r, created_at: old ? old.created_at : r.created_at, synced_at: server.tick(), data: JSON.parse(JSON.stringify(r.data)) };
        server.rows.set(k, row); out.push({ id: r.id });
      }
      server.calls.push(['upsert', this.upsertRows.map(r => r.kind + ':' + r.id)]);
      return { data: this.returning ? out : null, error: null };
    }
    let rows = Array.from(server.rows.values()).filter(r => r.user_id === user.id);     // RLS select
    for (const f of this.filters) rows = rows.filter(f);
    for (const [col, asc] of [...this.orders].reverse()) rows.sort((a, b) => (a[col] < b[col] ? -1 : a[col] > b[col] ? 1 : 0) * (asc ? 1 : -1));
    if (this.rng) rows = rows.slice(this.rng[0], this.rng[1] + 1);
    return { data: rows.map(r => ({ ...r, data: JSON.parse(JSON.stringify(r.data)) })), error: null };
  }
}
