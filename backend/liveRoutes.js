// Live state routes — replaces Firebase RTDB for attendance + team picker
// All data is in PostgreSQL on the same VM (sub-millisecond queries)

const express = require('express');
const { createDrawState, advanceDraw, revealCount, isDrawComplete, KNOCKOUT_SLOTS, KNOCKOUT_DEPENDENTS } = require('./mundialDraw');
const router = express.Router();

// Live state is always validated against PostgreSQL, never an HTTP cache.
router.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

// Pool is injected via setup function
let pool = null;

function setup(dbPool) {
  pool = dbPool;
}

// --- Helper: bump version counter ---
async function bumpVersion(key, queryable) {
  await (queryable || pool).query(
    `UPDATE live_version SET version = version + 1 WHERE key = $1`,
    [key]
  );
}

async function getVersion(key) {
  const r = await pool.query(`SELECT version FROM live_version WHERE key = $1`, [key]);
  const version = Number(r.rows[0]?.version ?? 0);
  if (!Number.isSafeInteger(version) || version < 0) throw new Error('Invalid live version');
  return version;
}

// Publish attendance data and its version atomically: failed version updates
// must never leave committed changes invisible to conditional readers.
async function mutateAttendance(write) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await write(client);
    await bumpVersion('attendance', client);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

// =============================================================================
// ATTENDANCE
// =============================================================================

// GET /live/attendance?v=N — returns all attendance data + version
// If client version matches, returns 304
router.get('/attendance', async (req, res) => {
  try {
    const clientVersion = parseInt(req.query.v) || 0;
    const serverVersion = await getVersion('attendance');

    if (clientVersion && clientVersion === serverVersion) {
      return res.status(304).end();
    }

    const rows = await pool.query(
      `SELECT steam_id, name, status, emoji_status, is_kaptan, kaptan_timestamp FROM attendance ORDER BY name`
    );

    // Build the response in Firebase-compatible format for easy migration
    const attendance = {};
    const emojis = {};
    const kaptanlik = {};

    for (const r of rows.rows) {
      attendance[r.steam_id] = { name: r.name, status: r.status };
      emojis[r.steam_id] = { name: r.name, status: r.emoji_status };
      kaptanlik[r.steam_id] = {
        name: r.name,
        isKaptan: r.is_kaptan,
        timestamp: r.kaptan_timestamp ? Number(r.kaptan_timestamp) : null,
      };
    }

    res.json({ version: serverVersion, attendance, emojis, kaptanlik });
  } catch (e) {
    console.error('[live/attendance GET]', e.message);
    res.status(500).json({ error: e.message });
  }
});

// POST /live/attendance/bulk — upsert multiple players at once
// Body: { players: [{ steamId, name, status?, emoji_status?, is_kaptan?, kaptan_timestamp? }] }
// NOTE: Must be defined BEFORE /attendance/:steamId to avoid Express matching 'bulk' as a steamId.
router.post('/attendance/bulk', async (req, res) => {
  try {
    const { players } = req.body;
    if (!Array.isArray(players)) {
      return res.status(400).json({ error: 'players array required' });
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      for (const p of players) {
        await client.query(
          `INSERT INTO attendance (steam_id, name, status, emoji_status, is_kaptan, kaptan_timestamp, updated_at)
           VALUES ($1, $2, COALESCE($3, 'no_response'), COALESCE($4, 'normal'), COALESCE($5, false), $6, NOW())
           ON CONFLICT (steam_id) DO UPDATE SET
             name = COALESCE(EXCLUDED.name, attendance.name),
             status = COALESCE($3, attendance.status),
             emoji_status = COALESCE($4, attendance.emoji_status),
             is_kaptan = COALESCE($5, attendance.is_kaptan),
             kaptan_timestamp = CASE WHEN $5 = false THEN NULL WHEN $6 IS NOT NULL THEN $6 ELSE attendance.kaptan_timestamp END,
             updated_at = NOW()`,
          [p.steamId, p.name, p.status || null, p.emoji_status || null, p.is_kaptan ?? null, p.kaptan_timestamp ?? null]
        );
      }
      await bumpVersion('attendance', client);
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }

    const version = await getVersion('attendance');
    res.json({ ok: true, version });
  } catch (e) {
    console.error('[live/attendance/bulk POST]', e.message);
    res.status(500).json({ error: e.message });
  }
});

// POST /live/attendance/reset — clear all attendance (admin action)
// NOTE: Must be defined BEFORE /attendance/:steamId to avoid Express matching 'reset' as a steamId.
router.post('/attendance/reset', async (req, res) => {
  try {
    await mutateAttendance((client) => client.query(`DELETE FROM attendance`));
    const version = await getVersion('attendance');
    res.json({ ok: true, version });
  } catch (e) {
    console.error('[live/attendance/reset POST]', e.message);
    res.status(500).json({ error: e.message });
  }
});

// POST /live/attendance/:steamId — upsert one player's attendance/emoji/kaptan
// Body: { name, status?, emoji_status?, is_kaptan?, kaptan_timestamp? }
router.post('/attendance/:steamId', async (req, res) => {
  try {
    const { steamId } = req.params;
    const { name, status, emoji_status, is_kaptan, kaptan_timestamp } = req.body;

    if (!steamId || !name) {
      return res.status(400).json({ error: 'steamId and name required' });
    }

    await mutateAttendance((client) => client.query(
      `INSERT INTO attendance (steam_id, name, status, emoji_status, is_kaptan, kaptan_timestamp, updated_at)
       VALUES ($1, $2, COALESCE($3, 'no_response'), COALESCE($4, 'normal'), COALESCE($5, false), $6, NOW())
       ON CONFLICT (steam_id) DO UPDATE SET
         name = COALESCE(EXCLUDED.name, attendance.name),
         status = COALESCE($3, attendance.status),
         emoji_status = COALESCE($4, attendance.emoji_status),
         is_kaptan = COALESCE($5, attendance.is_kaptan),
         kaptan_timestamp = CASE WHEN $5 = false THEN NULL WHEN $6 IS NOT NULL THEN $6 ELSE attendance.kaptan_timestamp END,
         updated_at = NOW()`,
      [steamId, name, status || null, emoji_status || null, is_kaptan ?? null, kaptan_timestamp ?? null]
    ));
    const version = await getVersion('attendance');
    res.json({ ok: true, version });
  } catch (e) {
    console.error('[live/attendance POST]', e.message);
    res.status(500).json({ error: e.message });
  }
});

// =============================================================================
// TEAM PICKER
// =============================================================================

// GET /live/team-picker?v=N — returns full team picker state + version
router.get('/team-picker', async (req, res) => {
  try {
    const clientVersion = parseInt(req.query.v) || 0;
    const serverVersion = await getVersion('team_picker');

    if (clientVersion && clientVersion === serverVersion) {
      return res.status(304).end();
    }

    const r = await pool.query(`SELECT * FROM team_picker WHERE id = 1`);
    const row = r.rows[0];
    if (!row) {
      return res.json({
        version: serverVersion,
        teamA: { players: {}, nameMode: 'generic', captainSteamId: '', kabile: '' },
        teamB: { players: {}, nameMode: 'generic', captainSteamId: '', kabile: '' },
        maps: {},
        overrides: {},
      });
    }

    res.json({
      version: serverVersion,
      teamA: {
        players: row.team_a_players || {},
        nameMode: row.team_a_name_mode || 'generic',
        captainSteamId: row.team_a_captain || '',
        kabile: row.team_a_kabile || '',
      },
      teamB: {
        players: row.team_b_players || {},
        nameMode: row.team_b_name_mode || 'generic',
        captainSteamId: row.team_b_captain || '',
        kabile: row.team_b_kabile || '',
      },
      maps: row.maps || {},
      overrides: row.overrides || {},
    });
  } catch (e) {
    console.error('[live/team-picker GET]', e.message);
    res.status(500).json({ error: e.message });
  }
});

// POST /live/team-picker/assign — assign player to a team
// Body: { steamId, team: 'A'|'B', player: { steamId, name, stats... } }
router.post('/team-picker/assign', async (req, res) => {
  try {
    const { steamId, team, player } = req.body;
    if (!steamId || !team || !player) {
      return res.status(400).json({ error: 'steamId, team, and player required' });
    }

    const col = team === 'A' ? 'team_a_players' : 'team_b_players';
    const otherCol = team === 'A' ? 'team_b_players' : 'team_a_players';

    // Add to target team, remove from other team
    await pool.query(
      `UPDATE team_picker SET
        ${col} = ${col} || $1::jsonb,
        ${otherCol} = ${otherCol} - $2,
        updated_at = NOW()
       WHERE id = 1`,
      [JSON.stringify({ [steamId]: player }), steamId]
    );

    await bumpVersion('team_picker');
    const version = await getVersion('team_picker');
    res.json({ ok: true, version });
  } catch (e) {
    console.error('[live/team-picker/assign POST]', e.message);
    res.status(500).json({ error: e.message });
  }
});

// POST /live/team-picker/remove — remove player from a team
// Body: { steamId, team: 'A'|'B' }
router.post('/team-picker/remove', async (req, res) => {
  try {
    const { steamId, team } = req.body;
    if (!steamId || !team) {
      return res.status(400).json({ error: 'steamId and team required' });
    }

    const col = team === 'A' ? 'team_a_players' : 'team_b_players';

    await pool.query(
      `UPDATE team_picker SET ${col} = ${col} - $1, updated_at = NOW() WHERE id = 1`,
      [steamId]
    );

    await bumpVersion('team_picker');
    const version = await getVersion('team_picker');
    res.json({ ok: true, version });
  } catch (e) {
    console.error('[live/team-picker/remove POST]', e.message);
    res.status(500).json({ error: e.message });
  }
});

// POST /live/team-picker/update — partial update (maps, nameMode, captain, overrides, kabile)
// Body: { field: value, ... } where fields can be:
//   teamA_nameMode, teamB_nameMode, teamA_captain, teamB_captain,
//   teamA_kabile, teamB_kabile, maps, overrides
router.post('/team-picker/update', async (req, res) => {
  try {
    const updates = req.body;
    const sets = [];
    const params = [];
    let paramIdx = 1;

    const fieldMap = {
      teamA_nameMode: 'team_a_name_mode',
      teamB_nameMode: 'team_b_name_mode',
      teamA_captain: 'team_a_captain',
      teamB_captain: 'team_b_captain',
      teamA_kabile: 'team_a_kabile',
      teamB_kabile: 'team_b_kabile',
    };

    for (const [key, val] of Object.entries(updates)) {
      if (fieldMap[key]) {
        sets.push(`${fieldMap[key]} = $${paramIdx}`);
        params.push(val);
        paramIdx++;
      } else if (key === 'maps' || key === 'overrides') {
        sets.push(`${key} = $${paramIdx}`);
        params.push(JSON.stringify(val));
        paramIdx++;
      }
    }

    if (sets.length === 0) {
      return res.status(400).json({ error: 'No valid fields to update' });
    }

    sets.push('updated_at = NOW()');
    await pool.query(`UPDATE team_picker SET ${sets.join(', ')} WHERE id = 1`, params);

    await bumpVersion('team_picker');
    const version = await getVersion('team_picker');
    res.json({ ok: true, version });
  } catch (e) {
    console.error('[live/team-picker/update POST]', e.message);
    res.status(500).json({ error: e.message });
  }
});

// POST /live/team-picker/override — update a single player's stat overrides
// Body: { steamId, stats: { L10_HLTV2: number, ... } | null }
router.post('/team-picker/override', async (req, res) => {
  try {
    const { steamId, stats } = req.body;
    if (!steamId) {
      return res.status(400).json({ error: 'steamId required' });
    }

    if (stats === null || stats === undefined) {
      // Remove override for this player
      await pool.query(
        `UPDATE team_picker SET overrides = overrides - $1, updated_at = NOW() WHERE id = 1`,
        [steamId]
      );
    } else {
      // Set/update override
      await pool.query(
        `UPDATE team_picker SET overrides = overrides || $1::jsonb, updated_at = NOW() WHERE id = 1`,
        [JSON.stringify({ [steamId]: stats })]
      );
    }

    await bumpVersion('team_picker');
    const version = await getVersion('team_picker');
    res.json({ ok: true, version });
  } catch (e) {
    console.error('[live/team-picker/override POST]', e.message);
    res.status(500).json({ error: e.message });
  }
});

// POST /live/team-picker/reset — reset everything
router.post('/team-picker/reset', async (req, res) => {
  try {
    await pool.query(
      `UPDATE team_picker SET
        team_a_players = '{}', team_b_players = '{}',
        team_a_name_mode = 'generic', team_b_name_mode = 'generic',
        team_a_captain = '', team_b_captain = '',
        team_a_kabile = '', team_b_kabile = '',
        maps = '{}', overrides = '{}',
        updated_at = NOW()
       WHERE id = 1`
    );
    await bumpVersion('team_picker');
    const version = await getVersion('team_picker');
    res.json({ ok: true, version });
  } catch (e) {
    console.error('[live/team-picker/reset POST]', e.message);
    res.status(500).json({ error: e.message });
  }
});

// ─── MVP Votes ───────────────────────────────────────────────────────────────

router.get('/mvp-votes', async (req, res) => {
  try {
    const clientVersion = parseInt(req.query.v) || 0;
    const serverVersion = await getVersion('mvp_votes');
    if (clientVersion && clientVersion === serverVersion) {
      return res.status(304).end();
    }

    const [votesRes, locksRes] = await Promise.all([
      pool.query(`SELECT date, voter_steam_id, voted_for_steam_id FROM mvp_votes`),
      pool.query(`SELECT date, locked, locked_by_uid, locked_by_name, locked_at FROM mvp_locks WHERE locked = true`),
    ]);

    // Transform votes to { [date]: { [voterSteamId]: votedForSteamId } }
    const votesByDate = {};
    for (const r of votesRes.rows) {
      if (!votesByDate[r.date]) votesByDate[r.date] = {};
      votesByDate[r.date][r.voter_steam_id] = r.voted_for_steam_id;
    }

    // Transform locks to { [date]: { locked: true, lockedAt, ... } }
    const lockedByDate = {};
    for (const r of locksRes.rows) {
      lockedByDate[r.date] = {
        locked: true,
        lockedAt: r.locked_at ? Number(r.locked_at) : null,
        lockedByUid: r.locked_by_uid || null,
        lockedByName: r.locked_by_name || null,
      };
    }

    res.json({ version: serverVersion, votesByDate, lockedByDate });
  } catch (e) {
    console.error('[live/mvp-votes GET]', e.message);
    res.status(500).json({ error: e.message });
  }
});

router.post('/mvp-votes/vote', async (req, res) => {
  try {
    const { date, voterSteamId, votedForSteamId } = req.body;
    if (!date || !voterSteamId || !votedForSteamId) {
      return res.status(400).json({ error: 'date, voterSteamId, and votedForSteamId required' });
    }
    if (voterSteamId === votedForSteamId) {
      return res.status(400).json({ error: 'self-vote not allowed' });
    }

    // Check if date is locked
    const lockCheck = await pool.query(`SELECT locked FROM mvp_locks WHERE date = $1 AND locked = true`, [date]);
    if (lockCheck.rows.length > 0) {
      return res.status(403).json({ error: 'date is locked' });
    }

    await pool.query(
      `INSERT INTO mvp_votes (date, voter_steam_id, voted_for_steam_id, updated_at)
       VALUES ($1, $2, $3, NOW())
       ON CONFLICT (date, voter_steam_id) DO UPDATE SET
         voted_for_steam_id = $3,
         updated_at = NOW()`,
      [date, voterSteamId, votedForSteamId]
    );
    await bumpVersion('mvp_votes');
    const version = await getVersion('mvp_votes');
    res.json({ ok: true, version });
  } catch (e) {
    console.error('[live/mvp-votes/vote POST]', e.message);
    res.status(500).json({ error: e.message });
  }
});

router.post('/mvp-votes/lock', async (req, res) => {
  try {
    const { date, lock, lockedByUid, lockedByName } = req.body;
    if (!date) {
      return res.status(400).json({ error: 'date required' });
    }

    if (lock) {
      await pool.query(
        `INSERT INTO mvp_locks (date, locked, locked_by_uid, locked_by_name, locked_at, updated_at)
         VALUES ($1, true, $2, $3, $4, NOW())
         ON CONFLICT (date) DO UPDATE SET
           locked = true,
           locked_by_uid = $2,
           locked_by_name = $3,
           locked_at = $4,
           updated_at = NOW()`,
        [date, lockedByUid || null, lockedByName || null, Date.now()]
      );
    } else {
      await pool.query(`DELETE FROM mvp_locks WHERE date = $1`, [date]);
    }

    await bumpVersion('mvp_votes');
    const version = await getVersion('mvp_votes');
    res.json({ ok: true, version });
  } catch (e) {
    console.error('[live/mvp-votes/lock POST]', e.message);
    res.status(500).json({ error: e.message });
  }
});

// ─── Batak Captains ──────────────────────────────────────────────────────────

router.get('/batak-captains', async (req, res) => {
  try {
    const clientVersion = parseInt(req.query.v) || 0;
    const serverVersion = await getVersion('batak_captains');
    if (clientVersion && clientVersion === serverVersion) {
      return res.status(304).end();
    }

    const rows = await pool.query(
      `SELECT date, team_key, steam_id, steam_name, team_name, set_by_uid, set_by_name, set_at FROM batak_captains ORDER BY date, team_key`
    );

    const captainsByDate = {};
    for (const r of rows.rows) {
      if (!captainsByDate[r.date]) captainsByDate[r.date] = {};
      captainsByDate[r.date][r.team_key] = {
        steamId: r.steam_id,
        steamName: r.steam_name || undefined,
        date: r.date,
        teamKey: r.team_key,
        teamName: r.team_name || undefined,
        setByUid: r.set_by_uid || undefined,
        setByName: r.set_by_name || undefined,
        setAt: r.set_at ? Number(r.set_at) : undefined,
      };
    }

    res.json({ version: serverVersion, captainsByDate });
  } catch (e) {
    console.error('[live/batak-captains GET]', e.message);
    res.status(500).json({ error: e.message });
  }
});

router.post('/batak-captains/set', async (req, res) => {
  try {
    const { date, teamKey, steamId, steamName, teamName, setByUid, setByName, setAt } = req.body;
    if (!date || !teamKey || !steamId) {
      return res.status(400).json({ error: 'date, teamKey, steamId required' });
    }

    await pool.query(
      `INSERT INTO batak_captains (date, team_key, steam_id, steam_name, team_name, set_by_uid, set_by_name, set_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW())
       ON CONFLICT (date, team_key) DO UPDATE SET
         steam_id = $3, steam_name = $4, team_name = $5,
         set_by_uid = $6, set_by_name = $7, set_at = $8,
         updated_at = NOW()`,
      [date, teamKey, steamId, steamName || null, teamName || null, setByUid || null, setByName || null, setAt || null]
    );

    await bumpVersion('batak_captains');
    const version = await getVersion('batak_captains');
    res.json({ ok: true, version });
  } catch (e) {
    console.error('[live/batak-captains/set POST]', e.message);
    res.status(500).json({ error: e.message });
  }
});

// ─── Token Wars Captains ─────────────────────────────────────────────────────

router.get('/token-wars-captains', async (req, res) => {
  try {
    const clientVersion = parseInt(req.query.v) || 0;
    const serverVersion = await getVersion('token_wars_captains');
    if (clientVersion && clientVersion === serverVersion) {
      return res.status(304).end();
    }

    const rows = await pool.query(
      `SELECT date, team_key, steam_id, steam_name, team_name, set_by_uid, set_by_name, set_at FROM token_wars_captains ORDER BY date, team_key`
    );

    const captainsByDate = {};
    for (const r of rows.rows) {
      if (!captainsByDate[r.date]) captainsByDate[r.date] = {};
      captainsByDate[r.date][r.team_key] = {
        steamId: r.steam_id,
        steamName: r.steam_name || undefined,
        date: r.date,
        teamKey: r.team_key,
        teamName: r.team_name || undefined,
        setByUid: r.set_by_uid || undefined,
        setByName: r.set_by_name || undefined,
        setAt: r.set_at ? Number(r.set_at) : undefined,
      };
    }

    res.json({ version: serverVersion, captainsByDate });
  } catch (e) {
    console.error('[live/token-wars-captains GET]', e.message);
    res.status(500).json({ error: e.message });
  }
});

router.post('/token-wars-captains/set', async (req, res) => {
  try {
    const { date, teamKey, steamId, steamName, teamName, setByUid, setByName, setAt } = req.body;
    if (!date || !teamKey || !steamId) {
      return res.status(400).json({ error: 'date, teamKey, steamId required' });
    }

    await pool.query(
      `INSERT INTO token_wars_captains (date, team_key, steam_id, steam_name, team_name, set_by_uid, set_by_name, set_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW())
       ON CONFLICT (date, team_key) DO UPDATE SET
         steam_id = $3, steam_name = $4, team_name = $5,
         set_by_uid = $6, set_by_name = $7, set_at = $8,
         updated_at = NOW()`,
      [date, teamKey, steamId, steamName || null, teamName || null, setByUid || null, setByName || null, setAt || null]
    );

    await bumpVersion('token_wars_captains');
    const version = await getVersion('token_wars_captains');
    res.json({ ok: true, version });
  } catch (e) {
    console.error('[live/token-wars-captains/set POST]', e.message);
    res.status(500).json({ error: e.message });
  }
});

// ─── Superliga Captains ──────────────────────────────────────────────────────

router.get('/superliga-captains', async (req, res) => {
  try {
    const clientVersion = parseInt(req.query.v) || 0;
    const serverVersion = await getVersion('superliga_captains');
    if (clientVersion && clientVersion === serverVersion) {
      return res.status(304).end();
    }

    const rows = await pool.query(
      `SELECT date, team_key, steam_id, steam_name, team_name, set_by_uid, set_by_name, set_at FROM superliga_captains ORDER BY date, team_key`
    );

    const captainsByDate = {};
    for (const r of rows.rows) {
      if (!captainsByDate[r.date]) captainsByDate[r.date] = {};
      captainsByDate[r.date][r.team_key] = {
        steamId: r.steam_id,
        steamName: r.steam_name || undefined,
        date: r.date,
        teamKey: r.team_key,
        teamName: r.team_name || undefined,
        setByUid: r.set_by_uid || undefined,
        setByName: r.set_by_name || undefined,
        setAt: r.set_at ? Number(r.set_at) : undefined,
      };
    }

    res.json({ version: serverVersion, captainsByDate });
  } catch (e) {
    console.error('[live/superliga-captains GET]', e.message);
    res.status(500).json({ error: e.message });
  }
});

router.post('/superliga-captains/set', async (req, res) => {
  try {
    const { date, teamKey, steamId, steamName, teamName, setByUid, setByName, setAt } = req.body;
    if (!date || !teamKey || !steamId) {
      return res.status(400).json({ error: 'date, teamKey, steamId required' });
    }

    await pool.query(
      `INSERT INTO superliga_captains (date, team_key, steam_id, steam_name, team_name, set_by_uid, set_by_name, set_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW())
       ON CONFLICT (date, team_key) DO UPDATE SET
         steam_id = $3, steam_name = $4, team_name = $5,
         set_by_uid = $6, set_by_name = $7, set_at = $8,
         updated_at = NOW()`,
      [date, teamKey, steamId, steamName || null, teamName || null, setByUid || null, setByName || null, setAt || null]
    );

    await bumpVersion('superliga_captains');
    const version = await getVersion('superliga_captains');
    res.json({ ok: true, version });
  } catch (e) {
    console.error('[live/superliga-captains/set POST]', e.message);
    res.status(500).json({ error: e.message });
  }
});

// ─── Superliga Manuel Maç Sonucu Override'ları ───────────────────────────────

router.get('/superliga-map-overrides', async (req, res) => {
  try {
    const clientVersion = parseInt(req.query.v) || 0;
    const serverVersion = await getVersion('superliga_map_overrides');
    if (clientVersion && clientVersion === serverVersion) {
      return res.status(304).end();
    }

    const rows = await pool.query(
      `SELECT date, map_name, team1_name, team1_score, team2_name, team2_score, set_by_uid, set_by_name, set_at FROM superliga_map_overrides ORDER BY date, map_name`
    );

    const overridesByDate = {};
    for (const r of rows.rows) {
      if (!overridesByDate[r.date]) overridesByDate[r.date] = [];
      overridesByDate[r.date].push({
        date: r.date,
        mapName: r.map_name,
        team1Name: r.team1_name || undefined,
        team1Score: r.team1_score,
        team2Name: r.team2_name || undefined,
        team2Score: r.team2_score,
        setByUid: r.set_by_uid || undefined,
        setByName: r.set_by_name || undefined,
        setAt: r.set_at ? Number(r.set_at) : undefined,
      });
    }

    res.json({ version: serverVersion, overridesByDate });
  } catch (e) {
    console.error('[live/superliga-map-overrides GET]', e.message);
    res.status(500).json({ error: e.message });
  }
});

router.post('/superliga-map-overrides/set', async (req, res) => {
  try {
    const { date, mapName, team1Name, team1Score, team2Name, team2Score, setByUid, setByName, setAt } = req.body;
    if (!date || !mapName) {
      return res.status(400).json({ error: 'date, mapName required' });
    }
    const s1 = Number(team1Score);
    const s2 = Number(team2Score);
    if (!Number.isInteger(s1) || !Number.isInteger(s2) || s1 < 0 || s2 < 0) {
      return res.status(400).json({ error: 'team1Score and team2Score must be non-negative integers' });
    }

    await pool.query(
      `INSERT INTO superliga_map_overrides (date, map_name, team1_name, team1_score, team2_name, team2_score, set_by_uid, set_by_name, set_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, NOW())
       ON CONFLICT (date, map_name) DO UPDATE SET
         team1_name = $3, team1_score = $4, team2_name = $5, team2_score = $6,
         set_by_uid = $7, set_by_name = $8, set_at = $9,
         updated_at = NOW()`,
      [date, mapName, team1Name || null, s1, team2Name || null, s2, setByUid || null, setByName || null, setAt || null]
    );

    await bumpVersion('superliga_map_overrides');
    const version = await getVersion('superliga_map_overrides');
    res.json({ ok: true, version });
  } catch (e) {
    console.error('[live/superliga-map-overrides/set POST]', e.message);
    res.status(500).json({ error: e.message });
  }
});

router.post('/superliga-map-overrides/delete', async (req, res) => {
  try {
    const { date, mapName } = req.body;
    if (!date || !mapName) {
      return res.status(400).json({ error: 'date, mapName required' });
    }

    await pool.query(`DELETE FROM superliga_map_overrides WHERE date = $1 AND map_name = $2`, [date, mapName]);

    await bumpVersion('superliga_map_overrides');
    const version = await getVersion('superliga_map_overrides');
    res.json({ ok: true, version });
  } catch (e) {
    console.error('[live/superliga-map-overrides/delete POST]', e.message);
    res.status(500).json({ error: e.message });
  }
});

// ─── Superliga Tamamen Manuel Geceler ────────────────────────────────────────
// Demo/istatistik olmayan geceler (ör. sadece oyun gecesi) için takım kadroları
// ve harita skorları elle girilir; lig hesabına dahil edilir.

function normalizeManualPlayers(arr) {
  return (Array.isArray(arr) ? arr : [])
    .map((p) => ({
      steamId: String(p?.steamId || '').trim(),
      name: p?.name != null ? String(p.name) : undefined,
    }))
    .filter((p) => p.steamId);
}

function normalizeManualMaps(arr) {
  return (Array.isArray(arr) ? arr : [])
    .map((m) => ({
      mapName: String(m?.mapName || '').trim(),
      team1Score: Number(m?.team1Score),
      team2Score: Number(m?.team2Score),
    }))
    .filter(
      (m) =>
        m.mapName &&
        Number.isInteger(m.team1Score) &&
        Number.isInteger(m.team2Score) &&
        m.team1Score >= 0 &&
        m.team2Score >= 0
    );
}

router.get('/superliga-manual-nights', async (req, res) => {
  try {
    const clientVersion = parseInt(req.query.v) || 0;
    const serverVersion = await getVersion('superliga_manual_nights');
    if (clientVersion && clientVersion === serverVersion) {
      return res.status(304).end();
    }

    const rows = await pool.query(
      `SELECT date, team1_name, team2_name, team1_players, team2_players, maps, set_by_uid, set_by_name, set_at FROM superliga_manual_nights ORDER BY date`
    );

    const manualNightsByDate = {};
    for (const r of rows.rows) {
      manualNightsByDate[r.date] = {
        date: r.date,
        team1Name: r.team1_name || undefined,
        team2Name: r.team2_name || undefined,
        team1Players: Array.isArray(r.team1_players) ? r.team1_players : [],
        team2Players: Array.isArray(r.team2_players) ? r.team2_players : [],
        maps: Array.isArray(r.maps) ? r.maps : [],
        setByUid: r.set_by_uid || undefined,
        setByName: r.set_by_name || undefined,
        setAt: r.set_at ? Number(r.set_at) : undefined,
      };
    }

    res.json({ version: serverVersion, manualNightsByDate });
  } catch (e) {
    console.error('[live/superliga-manual-nights GET]', e.message);
    res.status(500).json({ error: e.message });
  }
});

router.post('/superliga-manual-nights/set', async (req, res) => {
  try {
    const { date, team1Name, team2Name, team1Players, team2Players, maps, setByUid, setByName, setAt } = req.body;
    if (!date) {
      return res.status(400).json({ error: 'date required' });
    }
    const t1 = normalizeManualPlayers(team1Players);
    const t2 = normalizeManualPlayers(team2Players);
    const normMaps = normalizeManualMaps(maps);
    if (!normMaps.length) {
      return res.status(400).json({ error: 'at least one valid map (non-negative integer scores) required' });
    }

    await pool.query(
      `INSERT INTO superliga_manual_nights (date, team1_name, team2_name, team1_players, team2_players, maps, set_by_uid, set_by_name, set_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, NOW())
       ON CONFLICT (date) DO UPDATE SET
         team1_name = $2, team2_name = $3, team1_players = $4, team2_players = $5, maps = $6,
         set_by_uid = $7, set_by_name = $8, set_at = $9,
         updated_at = NOW()`,
      [
        date,
        team1Name || null,
        team2Name || null,
        JSON.stringify(t1),
        JSON.stringify(t2),
        JSON.stringify(normMaps),
        setByUid || null,
        setByName || null,
        setAt || null,
      ]
    );

    await bumpVersion('superliga_manual_nights');
    const version = await getVersion('superliga_manual_nights');
    res.json({ ok: true, version });
  } catch (e) {
    console.error('[live/superliga-manual-nights/set POST]', e.message);
    res.status(500).json({ error: e.message });
  }
});

router.post('/superliga-manual-nights/delete', async (req, res) => {
  try {
    const { date } = req.body;
    if (!date) {
      return res.status(400).json({ error: 'date required' });
    }

    await pool.query(`DELETE FROM superliga_manual_nights WHERE date = $1`, [date]);

    await bumpVersion('superliga_manual_nights');
    const version = await getVersion('superliga_manual_nights');
    res.json({ ok: true, version });
  } catch (e) {
    console.error('[live/superliga-manual-nights/delete POST]', e.message);
    res.status(500).json({ error: e.message });
  }
});

// ─── Kupa sezonları: Batak Mundial, Batak Mundial Sezon 2 (kura + eleme tablosu) ─────
// Her sezonun kura sonucu ve eleme maçları kendi key/value tablosunda tutulur;
// böylece yeni sezonun kurası arşivlenen sezonu etkilemez:
//   'draw'      → kura durumu (torbalar, gruplar, şimdiye kadar açılan toplar)
//   'ko:<slot>' → eleme maçı sonucu (qf1..qf4, sf1, sf2, final)
// Gece puanlaması (kaptan, eksik maç, manuel gece) Superliga tablolarını kullanır.
// Frontend karşılığı: frontend-nextjs/src/lib/cupSeasons.ts
const CUP_SEASONS = [
  { slug: 'mundial', table: 'mundial_state', versionKey: 'mundial' },
  // Sezon ilk olarak "Kaptan-ı Batak" adıyla açıldı; tablo adı veri kaybolmasın diye aynı kaldı.
  { slug: 'mundial-sezon-2', table: 'kaptan_i_batak_state', versionKey: 'kaptan_i_batak' },
];

for (const { slug, table, versionKey } of CUP_SEASONS) {
  router.get(`/${slug}`, async (req, res) => {
    try {
      const clientVersion = parseInt(req.query.v) || 0;
      const serverVersion = await getVersion(versionKey);
      if (clientVersion && clientVersion === serverVersion) {
        return res.status(304).end();
      }

      const rows = await pool.query(`SELECT key, value FROM ${table}`);
      let draw = null;
      const knockout = {};
      for (const r of rows.rows) {
        if (r.key === 'draw') draw = r.value;
        else if (r.key.startsWith('ko:')) knockout[r.key.slice(3)] = r.value;
      }

      res.json({ version: serverVersion, serverTime: Date.now(), draw, knockout });
    } catch (e) {
      console.error(`[live/${slug} GET]`, e.message);
      res.status(500).json({ error: e.message });
    }
  });

  // Kurayı açar: torbalar ve gruplar hazır, henüz top çekilmedi. Toplar
  // /<sezon>/draw-next ile tek tek, tıklandığı anda sunucuda çekilir.
  router.post(`/${slug}/draw-start`, async (req, res) => {
    try {
      const { pots, groupCount, setByUid, setByName } = req.body || {};
      let state;
      try {
        state = createDrawState(pots, Number(groupCount));
      } catch (validationError) {
        return res.status(400).json({ error: validationError.message });
      }
      const draw = {
        ...state,
        createdAt: Date.now(),
        setByUid: setByUid ? String(setByUid) : undefined,
        setByName: setByName ? String(setByName).slice(0, 80) : undefined,
      };

      // Tek kura: aynı anda iki başlatma olursa yalnızca ilki kaydedilir.
      const inserted = await pool.query(
        `INSERT INTO ${table} (key, value, updated_at) VALUES ('draw', $1, NOW())
         ON CONFLICT (key) DO NOTHING RETURNING key`,
        [JSON.stringify(draw)]
      );
      if (!inserted.rows.length) {
        return res.status(409).json({ error: 'Kura zaten başladı. Yeniden başlatmak için önce sıfırlayın.' });
      }

      await bumpVersion(versionKey);
      const version = await getVersion(versionKey);
      res.json({ ok: true, version, draw });
    } catch (e) {
      console.error(`[live/${slug}/draw-start POST]`, e.message);
      res.status(500).json({ error: e.message });
    }
  });

  // Bir sonraki topu açar. `cursor` istemcinin gördüğü açılmış top sayısıdır;
  // iki kişi aynı anda tıklarsa ikincisi 409 alır ve kura iki kez ilerlemez.
  router.post(`/${slug}/draw-next`, async (req, res) => {
    const { cursor, byName } = req.body || {};
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const row = await client.query(`SELECT value FROM ${table} WHERE key = 'draw' FOR UPDATE`);
      const current = row.rows[0]?.value;
      if (!current) {
        await client.query('ROLLBACK');
        return res.status(404).json({ error: 'Kura başlatılmadı.' });
      }
      if (!Array.isArray(current.steps) || isDrawComplete(current)) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'Kura tamamlandı.' });
      }
      if (!Number.isInteger(cursor) || cursor !== revealCount(current)) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'Bu top az önce çekildi; ekran güncelleniyor.', stale: true });
      }

      const { state, reveal } = advanceDraw(current, undefined, { by: byName ? String(byName).slice(0, 80) : undefined });
      await client.query(`UPDATE ${table} SET value = $1, updated_at = NOW() WHERE key = 'draw'`, [JSON.stringify(state)]);
      await bumpVersion(versionKey, client);
      await client.query('COMMIT');
      const version = await getVersion(versionKey);
      res.json({ ok: true, version, reveal, cursor: revealCount(state) });
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      console.error(`[live/${slug}/draw-next POST]`, e.message);
      res.status(500).json({ error: e.message });
    } finally {
      client.release();
    }
  });

  // Kurayı ve ona bağlı tüm eleme sonuçlarını siler.
  router.post(`/${slug}/draw-reset`, async (req, res) => {
    try {
      await pool.query(`DELETE FROM ${table}`);
      await bumpVersion(versionKey);
      const version = await getVersion(versionKey);
      res.json({ ok: true, version });
    } catch (e) {
      console.error(`[live/${slug}/draw-reset POST]`, e.message);
      res.status(500).json({ error: e.message });
    }
  });

  router.post(`/${slug}/knockout-set`, async (req, res) => {
    try {
      const { slot, player1SteamId, player2SteamId, winnerSteamId, score, date, setByUid, setByName, setAt } = req.body || {};
      if (!KNOCKOUT_SLOTS.includes(slot)) {
        return res.status(400).json({ error: 'invalid slot' });
      }
      const p1 = String(player1SteamId || '').trim();
      const p2 = String(player2SteamId || '').trim();
      const winner = String(winnerSteamId || '').trim();
      if (!p1 || !p2 || p1 === p2) {
        return res.status(400).json({ error: 'two different players required' });
      }
      if (winner !== p1 && winner !== p2) {
        return res.status(400).json({ error: 'winner must be one of the players' });
      }
      if (date != null && date !== '' && !/^\d{4}-\d{2}-\d{2}$/.test(String(date))) {
        return res.status(400).json({ error: 'date must be YYYY-MM-DD' });
      }

      const value = {
        player1SteamId: p1,
        player2SteamId: p2,
        winnerSteamId: winner,
        score: score ? String(score).trim().slice(0, 20) : undefined,
        date: date ? String(date) : undefined,
        setByUid: setByUid ? String(setByUid) : undefined,
        setByName: setByName ? String(setByName).slice(0, 80) : undefined,
        setAt: Number.isFinite(Number(setAt)) ? Number(setAt) : Date.now(),
      };

      await pool.query(
        `INSERT INTO ${table} (key, value, updated_at) VALUES ($1, $2, NOW())
         ON CONFLICT (key) DO UPDATE SET value = $2, updated_at = NOW()`,
        [`ko:${slot}`, JSON.stringify(value)]
      );

      await bumpVersion(versionKey);
      const version = await getVersion(versionKey);
      res.json({ ok: true, version });
    } catch (e) {
      console.error(`[live/${slug}/knockout-set POST]`, e.message);
      res.status(500).json({ error: e.message });
    }
  });

  router.post(`/${slug}/knockout-delete`, async (req, res) => {
    try {
      const { slot } = req.body || {};
      if (!KNOCKOUT_SLOTS.includes(slot)) {
        return res.status(400).json({ error: 'invalid slot' });
      }
      const keys = [slot, ...KNOCKOUT_DEPENDENTS[slot]].map((s) => `ko:${s}`);
      await pool.query(`DELETE FROM ${table} WHERE key = ANY($1)`, [keys]);

      await bumpVersion(versionKey);
      const version = await getVersion(versionKey);
      res.json({ ok: true, version });
    } catch (e) {
      console.error(`[live/${slug}/knockout-delete POST]`, e.message);
      res.status(500).json({ error: e.message });
    }
  });
}

// ─── Batak Super Kupa ────────────────────────────────────────────────────────

router.get('/batak-super-kupa', async (req, res) => {
  try {
    const clientVersion = parseInt(req.query.v) || 0;
    const serverVersion = await getVersion('batak_super_kupa');
    if (clientVersion && clientVersion === serverVersion) {
      return res.status(304).end();
    }

    const rows = await pool.query(`SELECT * FROM batak_super_kupa`);

    const bracket = {};
    for (const r of rows.rows) {
      bracket[r.slot] = {
        player1SteamId: r.player1_steam_id,
        player1Name: r.player1_name,
        player1League: r.player1_league,
        player2SteamId: r.player2_steam_id,
        player2Name: r.player2_name,
        player2League: r.player2_league,
        winnerSteamId: r.winner_steam_id || undefined,
        score: r.score || undefined,
        date: r.date || undefined,
        setByUid: r.set_by_uid || undefined,
        setByName: r.set_by_name || undefined,
        setAt: r.set_at ? Number(r.set_at) : undefined,
      };
    }

    res.json({ version: serverVersion, bracket });
  } catch (e) {
    console.error('[live/batak-super-kupa GET]', e.message);
    res.status(500).json({ error: e.message });
  }
});

router.post('/batak-super-kupa/set', async (req, res) => {
  try {
    const { slot, player1SteamId, player1Name, player1League,
            player2SteamId, player2Name, player2League,
            winnerSteamId, score, date, setByUid, setByName, setAt } = req.body;
    if (!slot || !player1SteamId || !player2SteamId) {
      return res.status(400).json({ error: 'slot, player1SteamId, player2SteamId required' });
    }

    await pool.query(
      `INSERT INTO batak_super_kupa (slot, player1_steam_id, player1_name, player1_league,
         player2_steam_id, player2_name, player2_league, winner_steam_id, score, date,
         set_by_uid, set_by_name, set_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,NOW())
       ON CONFLICT (slot) DO UPDATE SET
         player1_steam_id=$2, player1_name=$3, player1_league=$4,
         player2_steam_id=$5, player2_name=$6, player2_league=$7,
         winner_steam_id=$8, score=$9, date=$10,
         set_by_uid=$11, set_by_name=$12, set_at=$13, updated_at=NOW()`,
      [slot, player1SteamId, player1Name || '', player1League || '',
       player2SteamId, player2Name || '', player2League || '',
       winnerSteamId || null, score || null, date || null,
       setByUid || null, setByName || null, setAt || null]
    );

    await bumpVersion('batak_super_kupa');
    const version = await getVersion('batak_super_kupa');
    res.json({ ok: true, version });
  } catch (e) {
    console.error('[live/batak-super-kupa/set POST]', e.message);
    res.status(500).json({ error: e.message });
  }
});

router.post('/batak-super-kupa/delete', async (req, res) => {
  try {
    const { slot } = req.body;
    if (!slot) return res.status(400).json({ error: 'slot required' });

    await pool.query(`DELETE FROM batak_super_kupa WHERE slot = $1`, [slot]);
    // Cascade: deleting a semi-final also clears the final
    if (slot === 'semi1' || slot === 'semi2') {
      await pool.query(`DELETE FROM batak_super_kupa WHERE slot = 'final'`);
    }

    await bumpVersion('batak_super_kupa');
    const version = await getVersion('batak_super_kupa');
    res.json({ ok: true, version });
  } catch (e) {
    console.error('[live/batak-super-kupa/delete POST]', e.message);
    res.status(500).json({ error: e.message });
  }
});

router.post('/batak-super-kupa/reset', async (req, res) => {
  try {
    await pool.query(`DELETE FROM batak_super_kupa`);
    await bumpVersion('batak_super_kupa');
    const version = await getVersion('batak_super_kupa');
    res.json({ ok: true, version });
  } catch (e) {
    console.error('[live/batak-super-kupa/reset POST]', e.message);
    res.status(500).json({ error: e.message });
  }
});

// ─── Token Wars ─────────────────────────────────────────────
router.get('/token-wars', async (req, res) => {
  try {
    const clientVersion = parseInt(req.query.v) || 0;
    const currentVersion = await getVersion('token_wars');
    if (clientVersion > 0 && clientVersion === currentVersion) {
      return res.status(304).end();
    }

    const { rows } = await pool.query(
      `SELECT id, actor_steam_id, target_steam_id, token_type, set_by_uid, set_by_name, set_at
       FROM token_wars ORDER BY set_at`
    );

    const tokens = rows.map(row => ({
      id: row.id,
      actorSteamId: row.actor_steam_id,
      targetSteamId: row.target_steam_id,
      tokenType: row.token_type,
      setByUid: row.set_by_uid,
      setByName: row.set_by_name,
      setAt: row.set_at ? Number(row.set_at) : null
    }));

    res.json({ tokens, version: currentVersion });
  } catch (e) {
    console.error('[live/token-wars GET]', e.message);
    res.status(500).json({ error: e.message });
  }
});

router.post('/token-wars/set', async (req, res) => {
  try {
    const { actorSteamId, targetSteamId, tokenType, setByUid, setByName, setAt } = req.body;
    if (!actorSteamId || !targetSteamId || !tokenType) {
      return res.status(400).json({ error: 'actorSteamId, targetSteamId, tokenType required' });
    }

    await pool.query(
      `INSERT INTO token_wars (actor_steam_id, target_steam_id, token_type, set_by_uid, set_by_name, set_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,NOW())`,
      [actorSteamId, targetSteamId, tokenType, setByUid || null, setByName || null, setAt || null]
    );

    await bumpVersion('token_wars');
    const version = await getVersion('token_wars');
    res.json({ ok: true, version });
  } catch (e) {
    console.error('[live/token-wars/set POST]', e.message);
    res.status(500).json({ error: e.message });
  }
});

router.post('/token-wars/delete', async (req, res) => {
  try {
    const { id } = req.body;
    if (!id) {
      return res.status(400).json({ error: 'id required' });
    }

    await pool.query(
      `DELETE FROM token_wars WHERE id = $1`,
      [id]
    );

    await bumpVersion('token_wars');
    const version = await getVersion('token_wars');
    res.json({ ok: true, version });
  } catch (e) {
    console.error('[live/token-wars/delete POST]', e.message);
    res.status(500).json({ error: e.message });
  }
});

module.exports = { router, setup };
