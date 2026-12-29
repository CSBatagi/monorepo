import { NextResponse, type NextRequest } from 'next/server';
import { verifySessionToken, SESSION_COOKIE_NAME } from './authSession';
import { checkSessionAdmin } from './adminServer';
import { readJson } from './dataReader';
import { CUP_SEASONS, type CupSeasonSlug } from './cupSeasons';

/**
 * Who may open balls in a season's draw: Steam admins plus the players listed
 * in that season's config `drawOperators`. Returns the session when allowed.
 * Nobody may touch the draw of an archived season.
 */
export async function cupDrawOperator(req: NextRequest, slug: CupSeasonSlug) {
  const season = CUP_SEASONS[slug];
  if (season.archived) return null;
  const session = verifySessionToken(req.cookies.get(SESSION_COOKIE_NAME)?.value || '');
  if (!session) return null;
  const config = await readJson(season.configFile);
  const operators: unknown = config?.drawOperators;
  if (Array.isArray(operators) && operators.includes(session.steamId)) return session;
  try {
    if (await checkSessionAdmin(req)) return session;
  } catch {
    // Backend unavailable: treat as not an admin.
  }
  return null;
}

const BACKEND = process.env.BACKEND_INTERNAL_URL || 'http://backend:3000';
const AUTH_TOKEN = () => process.env.AUTH_TOKEN || '';

// Draw actions are restricted to admins and the configured draw operators.
const DRAW_ACTIONS = ['draw-start', 'draw-next', 'draw-reset'];
const KNOCKOUT_ACTIONS = ['knockout-set', 'knockout-delete'];

/** GET/POST proxy for one season's draw and knockout results (/api/live/<slug>). */
export function cupLiveHandlers(slug: CupSeasonSlug) {
  async function GET(req: NextRequest) {
    const v = req.nextUrl.searchParams.get('v') || '0';
    try {
      const res = await fetch(`${BACKEND}/live/${slug}?v=${v}`, { cache: 'no-store' });
      if (res.status === 304) return new Response(null, { status: 304 });
      const data = await res.json();
      return NextResponse.json(data, { status: res.status, headers: { 'Cache-Control': 'no-store' } });
    } catch (e: unknown) {
      return NextResponse.json({ error: e instanceof Error ? e.message : 'proxy error' }, { status: 502 });
    }
  }

  async function proxyPost(path: string, body: Record<string, unknown>) {
    const res = await fetch(`${BACKEND}/live/${slug}/${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${AUTH_TOKEN()}` },
      body: JSON.stringify(body),
    });
    const data = await res.json();
    return { data, status: res.status };
  }

  async function POST(req: NextRequest) {
    try {
      const body = await req.json();
      const action = body.action;
      if (!action) return NextResponse.json({ error: 'action required' }, { status: 400 });
      if (DRAW_ACTIONS.includes(action)) {
        if (CUP_SEASONS[slug].archived) return NextResponse.json({ error: 'Bu sezon arşivde; kurası değiştirilemez.' }, { status: 403 });
        const operator = await cupDrawOperator(req, slug);
        if (!operator) return NextResponse.json({ error: 'Kurayı yalnızca yöneticiler çekebilir.' }, { status: 403 });
        // Record who acted from the verified session, not from the request body.
        const who = { setByUid: operator.uid, setByName: operator.name || operator.steamId, byName: operator.name || operator.steamId };
        const { data, status } = await proxyPost(action, { ...body, ...who });
        return NextResponse.json(data, { status });
      }
      if (!KNOCKOUT_ACTIONS.includes(action)) return NextResponse.json({ error: 'invalid action' }, { status: 400 });
      const { data, status } = await proxyPost(action, body);
      return NextResponse.json(data, { status });
    } catch (e: unknown) {
      return NextResponse.json({ error: e instanceof Error ? e.message : 'proxy error' }, { status: 502 });
    }
  }

  return { GET, POST };
}

/** Tells the page whether the signed-in viewer may open draw balls. */
export function cupOperatorHandler(slug: CupSeasonSlug) {
  return async function GET(req: NextRequest) {
    const operator = await cupDrawOperator(req, slug);
    return NextResponse.json({ canOperate: !!operator }, { headers: { 'Cache-Control': 'no-store' } });
  };
}
