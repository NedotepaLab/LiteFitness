/* global WORKOUT_PLANS, renderHistory, renderProgress, refreshHomePlan */
'use strict';

const dodikSync = (() => {
  const panel = document.getElementById('workout-sync-panel');
  const form = document.getElementById('workout-sync-login');
  const status = document.getElementById('workout-sync-status');
  const logout = document.getElementById('workout-sync-logout');
  const config = window.DODIK_SYNC_CONFIG;
  let client, owner = null, ready = false, epoch = 0, flight = null, rerun = false;
  const ns = 'dodik-sync-v1:';
  const dateOptions = {day:'2-digit', month:'2-digit', year:'numeric', hour:'2-digit', minute:'2-digit'};

  function read(key, fallback) {
    try { return JSON.parse(localStorage.getItem(key)) ?? fallback; }
    catch { return fallback; }
  }
  function cacheKey(user) { return ns + 'history:' + user; }
  function prefix(user) { return ns + 'queue:' + user + ':'; }

  // Historical synced rows contain set counts, not exercise names.
  // Match known versions by their ordered set counts without relabeling old records.
  const legacy = {
    w1: [
      ['Тренировка 1', [['Жим лёжа',4],['Приседания',4],['Тяга штанги в наклоне',3],['Пресс',3]]]
    ],
    w2: [
      ['Тренировка 2', [['Жим сидя / гантели',4],['Румынская тяга',3],['Подтягивания / тяга верхнего блока',4],['Планка (сек / подход)',3]]],
      ['Плечи, бицепс и кор', [['Махи гантелями в стороны',3],['Разведения грудью на скамье',3],['Сгибания с гантелями стоя',3],['Молотки с гантелями',2],['Жим Паллофа на блоке',2],['Мёртвый жук',2]]],
      ['Плечи, бицепс и кор', [['Махи гантелями в стороны',3],['Разведения грудью на скамье',3],['Сгибания с гантелями стоя',3],['Молотки с гантелями',2],['Жим Паллофа на блоке',2]]],
      ['Плечи, бицепс и кор', [['Махи гантелями в стороны',3],['Разведения грудью на скамье',3],['Сгибания с гантелями стоя',3],['Молотки с гантелями',2],['Скручивания в тренажёре',3]]]
    ],
    home: [
      ['Домашняя', [['Отжимания от пола',4],['Приседания без веса',4],['Выпады на месте',3],['Скручивания / пресс',3]]]
    ]
  };
  function matchPlan(row) {
    if (!Object.hasOwn(WORKOUT_PLANS, row?.plan_id) || !Array.isArray(row.exercises)) return null;
    const versions = [WORKOUT_PLANS[row.plan_id], ...(legacy[row.plan_id] || []).map(([title, list]) => ({
      title, exercises: list.map(([name, setsCount]) => ({name, setsCount}))
    }))];
    return versions.find(plan => plan.exercises.length === row.exercises.length &&
      plan.exercises.every((ex, index) => ex.setsCount === row.exercises[index]?.totalSets));
  }

  // Rebuild display fields from the matching trusted plan and accept only numeric set data.
  function decode(row) {
    const plan = matchPlan(row);
    const created = new Date(row?.completed_at);
    if (!plan || !Number.isFinite(+created) || typeof row.id !== 'string' ||
        !Array.isArray(row.exercises) || row.exercises.length !== plan.exercises.length) return null;
    const exercises = row.exercises.map((ex, index) => {
      const expected = plan.exercises[index];
      if (!ex || !Number.isFinite(ex.weight) || ex.weight < 0 ||
          !Number.isInteger(ex.totalSets) || ex.totalSets !== expected.setsCount ||
          !Array.isArray(ex.repsList) || ex.repsList.length > ex.totalSets ||
          !ex.repsList.every(value => Number.isSafeInteger(value) && value > 0)) return null;
      const setValues = Array.isArray(ex.setValues) && ex.setValues.length === ex.totalSets &&
        ex.setValues.every(n => Number.isSafeInteger(n) && n >= 0) &&
        ex.setValues.filter(Boolean).join() === ex.repsList.join() ? ex.setValues : undefined;
      return {name:expected.name, weight:ex.weight, totalSets:ex.totalSets, setValues,
        completedSets:ex.repsList.length, repsList:ex.repsList};
    });
    if (exercises.includes(null)) return null;
    // The table is insert-only. A correction points to the original workout.
    const meta = row.exercises[0];
    const edited = typeof meta.workoutId === 'string' && /^[0-9a-f-]{36}$/i.test(meta.workoutId) &&
      Number.isSafeInteger(meta.editedAt) && meta.editedAt > 0;
    const durationSec = Number.isSafeInteger(meta.durationSec) && meta.durationSec >= 0
      ? meta.durationSec : undefined;
    return {id:edited ? meta.workoutId : row.id, revisionId:row.id, editedAt:edited ? meta.editedAt : 0,
      durationSec, planId:row.plan_id, planTitle:plan.title, completedAt:created.toISOString(),
      date:created.toLocaleString('ru-RU', dateOptions), exercises};
  }

  function pending(user) {
    const result = [];
    const keyStart = prefix(user);
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key?.startsWith(keyStart)) continue;
      const row = read(key, null);
      if (row?.user_id === user && row.id === key.slice(keyStart.length)) result.push(row);
    }
    return result;
  }

  function history() {
    if (!owner) return [];
    try {
      const cached = read(cacheKey(owner), []);
      const rows = [...(Array.isArray(cached) ? cached : []), ...pending(owner)];
      const latest = new Map();
      for (const raw of rows) {
        if (raw?.user_id !== owner) continue;
        const item = decode(raw);
        if (!item) continue;
        const prev = latest.get(item.id);
        if (!prev || item.editedAt > prev.editedAt ||
            (item.editedAt === prev.editedAt && item.revisionId > prev.revisionId)) latest.set(item.id, item);
      }
      return [...latest.values()]
        .sort((a,b) => b.completedAt.localeCompare(a.completedAt) || b.id.localeCompare(a.id));
    } catch { return []; }
  }

  function repaint() {
    renderHistory();
    renderProgress();
    refreshHomePlan();
  }

  function say(message) {
    status.textContent = message;
  }

  function reconcile(session) {
    const next = session?.user?.id ?? null;
    if (ready && owner === next) return;
    const changed = owner !== next;
    owner = next;
    if (changed) window.dispatchEvent(new Event('dodik-account-change'));
    document.getElementById('sync-account').textContent=owner ? session.user.email || 'Вход выполнен' : '';
    ready = true;
    epoch++;
    // A previous account's requests may finish, but no longer affect this UI.
    form.hidden = Boolean(owner);
    logout.hidden = !owner;
    form.querySelector('input[type=password]').value = '';
    say(owner ? 'Синхронизация подключена' : 'Войди на обоих устройствах. Старые записи останутся на этом устройстве.');
    repaint();
    if (owner) window.setTimeout(sync, 0);
  }

  function sync() {
    if (!owner || !client) return;
    if (flight) { rerun = true; return flight; }
    if (!navigator.onLine) { say('Нет сети. Новые записи ждут отправки.'); return; }
    const user = owner;
    const started = epoch;
    const current = () => epoch === started;
    flight = (async () => {
      try {
        const previousCache = localStorage.getItem(cacheKey(user));
        const queue = pending(user);
        // Keep the durable queue until the matching rows are confirmed in the pull.
        for (let i = 0; i < queue.length; i += 50) {
          const {error} = await client.from('dodik_workouts').upsert(queue.slice(i, i + 50), {
            onConflict:'user_id,id', ignoreDuplicates:true
          });
          if (!current()) return;
          if (error) throw error;
        }
        let cursor = null;
        const remote = [];
        for (;;) {
          let query = client.from('dodik_workouts').select('id,user_id,completed_at,plan_id,exercises')
            .eq('user_id', user).order('id', {ascending:true}).limit(100);
          if (cursor) query = query.gt('id', cursor);
          const {data, error} = await query;
          if (!current()) return;
          if (error || !Array.isArray(data)) throw error ?? new Error('Invalid sync response');
          remote.push(...data.filter(row => row.user_id === user));
          if (data.length < 100) break;
          const next = data.at(-1)?.id;
          if (!next || next === cursor) throw new Error('Invalid sync cursor');
          cursor = next;
        }
        // Another tab may already have confirmed and removed newer queue items.
        // Discard a conflicting snapshot and pull again instead of hiding those workouts.
        const snapshot = JSON.stringify(remote);
        const cached = localStorage.getItem(cacheKey(user));
        if (cached !== previousCache && cached !== snapshot) {
          rerun = true;
          return;
        }
        if (cached !== snapshot) localStorage.setItem(cacheKey(user), snapshot);
        const received = new Set(remote.filter(decode).map(row => row.id));
        for (const row of queue) if (received.has(row.id)) localStorage.removeItem(prefix(user) + row.id);
        say(pending(user).length ? 'Есть записи, ожидающие отправки' : 'Тренировки синхронизированы');
        repaint();
      } catch {
        if (current()) say('Не удалось синхронизировать. Повторим автоматически.');
      }
    })().finally(() => {
      flight = null;
      if (rerun) { rerun = false; window.setTimeout(sync, 0); }
    });
    return flight;
  }

  function enqueue(record, user) {
    if (!user || owner !== user) throw new Error('Sync account changed');
    const row = {
      id:record.editedAt ? crypto.randomUUID() : record.id, user_id:user, completed_at:record.completedAt, plan_id:record.planId,
      exercises:record.exercises.map(({weight,totalSets,repsList,setValues}) => ({weight,totalSets,repsList,setValues}))
    };
    const meta = row.exercises[0];
    if (Number.isSafeInteger(record.durationSec)) meta.durationSec = record.durationSec;
    if (record.editedAt) {
      meta.workoutId = record.id;
      meta.editedAt = record.editedAt;
    }
    const decoded = decode(row);
    if (!decoded || decoded.id !== record.id) throw new Error('Invalid workout data');
    localStorage.setItem(prefix(user) + row.id, JSON.stringify(row));
    if (!navigator.onLine) say('Сохранено на устройстве. Отправим, когда появится сеть.');
    window.setTimeout(sync, 0);
  }

  function start() {
    if (!config?.url || !config?.publishableKey) return;
    panel.hidden = false;
    const url = new URL(config.url);
    if (url.protocol !== 'https:' || !/^[a-z0-9]+\.supabase\.co$/.test(url.hostname) ||
        url.port || url.username || url.password || url.pathname !== '/' ||
        url.search || url.hash || !config.publishableKey.startsWith('sb_publishable_') ||
        typeof window.supabase?.createClient !== 'function') {
      say('Синхронизация не настроена. Тренировки сохраняются на устройстве.');
      return;
    }
    client = window.supabase.createClient(url.origin, config.publishableKey, {
      auth:{storage:window.localStorage, detectSessionInUrl:false, persistSession:true, autoRefreshToken:true},
      realtime:{transport:window.WebSocket}
    });
    say('Проверяем вход…');
    client.auth.onAuthStateChange((event, session) => {
      // Supabase's auth callback must stay synchronous; sync runs separately.
      if (event === 'INITIAL_SESSION' || event === 'SIGNED_IN' || event === 'SIGNED_OUT' || event === 'TOKEN_REFRESHED') {
        reconcile(session);
      }
    });

    form.addEventListener('submit', async event => {
      event.preventDefault();
      const email = form.querySelector('input[type=email]');
      const password = form.querySelector('input[type=password]');
      const button = form.querySelector('button');
      button.disabled = true;
      say('Входим…');
      try {
        const {error} = await client.auth.signInWithPassword({email:email.value.trim(),password:password.value});
        if (error) say(navigator.onLine ? 'Вход не удался. Проверь почту и пароль.' : 'Для входа нужен интернет.');
      } catch { say('Вход недоступен. Попробуй позже.'); }
      finally { password.value = ''; button.disabled = false; }
    });

    logout.addEventListener('click', async () => {
      if (!confirm('Выйти из аккаунта на этом устройстве?')) return;
      logout.disabled = true;
      try {
        const {error} = await client.auth.signOut({scope:'local'});
        if (error) say('Не удалось выйти. Попробуй ещё раз.');
      } catch { say('Не удалось выйти. Попробуй ещё раз.'); }
      finally { logout.disabled = false; }
    });
    let checking=false;
    async function resume(){
      if(checking || document.hidden) return;
      checking=true;
      const before=epoch;
      try {
        const {data,error}=await client.auth.getSession();
        if(before!==epoch) return;
        if(error) throw error;
        const previous=owner;
        reconcile(data.session);
        if(owner && previous===owner) sync();
      } catch {
        say('Не удалось проверить вход. Повторим при подключении.');
      } finally { checking=false; }
    }
    resume();
    window.addEventListener('pageshow',resume);
    window.addEventListener('online', resume);
    window.addEventListener('offline', () => { if (owner) say('Нет сети. Новые записи ждут отправки.'); });
    window.addEventListener('focus', resume);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) resume(); });
    window.addEventListener('storage', event => {
      if (owner && (event.key === cacheKey(owner) || event.key?.startsWith(prefix(owner)))) repaint();
    });
    window.setInterval(() => { if (!document.hidden) resume(); }, 60000);
  }

  return {start, enqueue, history, owner:() => owner, sync};
})();
