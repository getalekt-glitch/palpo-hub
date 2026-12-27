(function () {
  'use strict';
  var root = document.getElementById('maya-chat');
  if (!root) return;
  function el(id) { return document.getElementById('maya-' + id); }
  var launch = el('launch'), panel = el('panel'), close = el('close');
  var body = el('body'), log = el('log'), status = el('status');
  var consent = el('consent'), form = el('form'), input = el('input'), send = el('send');
  var challenge = el('turnstile'), telegram = el('telegram');
  var API = root.getAttribute('data-api'), SITEKEY = root.getAttribute('data-sitekey');
  var KEY = 'palpo_maya_web_session', TG = 'https://t.me/palpo_admin';
  var session = null, busy = false, lastSent = 0;
  var scriptPromise = null, widgetId = null, token = '', tokenWaiter = null;
  var mobile = window.matchMedia('(max-width: 640px)');
  var sticky = document.querySelector('.sticky'), header = document.querySelector('.pn-head');
  var frame = 0;

  function problem(code, message) {
    var e = new Error(message || code);
    e.code = code;
    return e;
  }
  function save(s) {
    session = s;
    try {
      if (s) sessionStorage.setItem(KEY, JSON.stringify(s));
      else sessionStorage.removeItem(KEY);
    } catch (e) {}
  }
  function valid() {
    return !!(session && typeof session.session_id === 'string' &&
      typeof session.session_token === 'string' && typeof session.expires_at === 'number' &&
      session.expires_at > Date.now() + 5000);
  }
  try {
    var stored = JSON.parse(sessionStorage.getItem(KEY) || 'null');
    session = stored;
    if (!valid()) save(null);
  } catch (e) { save(null); }

  function scrollDown() {
    body.scrollTop = body.scrollHeight;
    if (panel.scrollHeight > panel.clientHeight) panel.scrollTop = panel.scrollHeight;
  }
  function add(text, kind) {
    var p = document.createElement('p');
    p.className = 'maya-msg' + (kind ? ' maya-' + kind : '');
    p.textContent = text;
    log.appendChild(p);
    scrollDown();
  }
  function update() {
    send.disabled = busy || !input.value.trim();
  }
  function safeTelegram(url) {
    if (typeof url !== 'string') return TG;
    try {
      var u = new URL(url);
      if (u.protocol === 'https:' && u.hostname === 't.me' && u.pathname === '/palpo_admin') return u.href;
    } catch (e) {}
    return TG;
  }
  function explain(e) {
    switch (e && e.code) {
      case 'rate_limited':
      case 'daily_limit':
      case 'night_limit':
      case 'ip_limit':
      case 'session_limit':
      case 'paused':
        return 'Сейчас в чате достигнут лимит сообщений или чат временно недоступен. Можно продолжить разговор в Telegram.';
      case 'too_fast':
        return 'Пожалуйста, подождите несколько секунд перед следующим сообщением.';
      case 'turnstile_required':
      case 'turnstile_failed':
      case 'turnstile_unavailable':
        return 'Не удалось пройти проверку от ботов. Попробуйте ещё раз или напишите в Telegram.';
      case 'links_blocked':
        return 'Пожалуйста, напишите ваш вопрос словами, без ссылок.';
      case 'message_too_long':
      case 'body_too_large':
        return 'Напишите, пожалуйста, сообщение до 500 символов.';
      case 'empty_message':
        return 'Напишите, пожалуйста, ваш вопрос.';
      case 'duplicate_message':
        return 'Это сообщение уже получено. Если ответа пока нет, можно написать в Telegram.';
      case 'invalid_session':
        return 'Сессия чата закончилась. Отправьте новый вопрос или напишите в Telegram.';
      case 'timed_out':
        return 'Ответ задерживается. Можно немного подождать и задать вопрос позже или продолжить в Telegram.';
      case 'consent_required':
        return 'Чтобы отправить сообщение, отметьте согласие на обработку данных.';
      case 'network':
        return 'Не удалось связаться с чатом. Проверьте подключение или напишите в Telegram.';
      default:
        return 'Сейчас чат не может ответить. Пожалуйста, попробуйте позже или напишите в Telegram.';
    }
  }

  function loadTurnstile() {
    if (window.turnstile && typeof window.turnstile.render === 'function') return Promise.resolve();
    if (scriptPromise) return scriptPromise;
    scriptPromise = new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      var finished = false;
      var timer = setTimeout(function () { fail(); }, 15000);
      function fail() {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        s.remove();
        scriptPromise = null;
        reject(problem('turnstile_unavailable'));
      }
      s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit&onload=palpoMayaTurnstileReady';
      s.async = true;
      window.palpoMayaTurnstileReady = function () {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        resolve();
      };
      s.onerror = fail;
      document.head.appendChild(s);
    });
    return scriptPromise;
  }
  var challengeFailed = false;
  var challengeTimer = null;
  var CONNECTING = 'Подключаем проверку от ботов...';
  var CHECK_HINT = 'Отметьте проверку выше, чтобы отправить сообщение';
  function clearChallengeTimer() {
    clearTimeout(challengeTimer);
    challengeTimer = null;
  }
  function clearChallengeStatus() {
    if (status.textContent === CONNECTING || status.textContent === CHECK_HINT ||
        status.textContent === 'Проверяем, что вы не бот…') status.textContent = '';
  }
  function startChallengeTimer() {
    clearChallengeTimer();
    if (panel.hidden || token || !consent.checked) return;
    challengeTimer = setTimeout(function () {
      challengeTimer = null;
      if (!token && !panel.hidden && consent.checked && !valid()) status.textContent = CHECK_HINT;
    }, 3000);
  }
  function challengeError() {
    clearChallengeTimer();
    token = '';
    challengeFailed = true;
    if (tokenWaiter) {
      var w = tokenWaiter;
      tokenWaiter = null;
      w.reject(problem('turnstile_failed'));
    }
  }
  var rendering = null;
  function prepareTurnstile() {
    if (!token) {
      status.textContent = CONNECTING;
      startChallengeTimer();
    }
    if (widgetId !== null) return Promise.resolve();
    if (rendering) return rendering;
    rendering = loadTurnstile().then(function () {
      if (widgetId !== null || !consent.checked) return;
      widgetId = window.turnstile.render(challenge, {
        sitekey: SITEKEY,
        theme: 'light',
        language: 'ru',
        size: challenge.clientWidth > 0 && challenge.clientWidth < 300 ? 'compact' : 'normal',
        callback: function (value) {
          token = value;
          clearChallengeTimer();
          clearChallengeStatus();
          if (tokenWaiter) {
            var w = tokenWaiter;
            tokenWaiter = null;
            w.resolve(value);
          }
        },
        'expired-callback': function () {
          token = '';
          if (widgetId !== null && consent.checked) {
            try { window.turnstile.reset(widgetId); } catch (e) {}
          }
        },
        'error-callback': function () { challengeError(); return true; },
        'timeout-callback': function () { challengeError(); }
      });
      if (widgetId === undefined) widgetId = null;
      if (widgetId === null) throw problem('turnstile_unavailable');
      if (!panel.hidden) challenge.scrollIntoView({ block: 'nearest' });
    });
    rendering.catch(function () {
      clearChallengeTimer();
      clearChallengeStatus();
    });
    rendering.then(function () { rendering = null; }, function () { rendering = null; });
    return rendering;
  }
  function resetTurnstile() {
    token = '';
    clearChallengeTimer();
    if (widgetId !== null && window.turnstile) {
      try { window.turnstile.reset(widgetId); } catch (e) {}
    }
  }
  function removeTurnstile() {
    clearChallengeTimer();
    if (widgetId !== null && window.turnstile) {
      try { window.turnstile.remove(widgetId); } catch (e) {}
    }
    widgetId = null;
    token = '';
    challenge.textContent = '';
  }
  function getToken() {
    return prepareTurnstile().then(function () {
      if (!consent.checked) throw problem('consent_required');
      if (token) return token;
      if (challengeFailed) {
        challengeFailed = false;
        resetTurnstile();
      }
      if (widgetId === null) throw problem('turnstile_failed');
      return new Promise(function (resolve, reject) {
        var timer = setTimeout(function () {
          tokenWaiter = null;
          reject(problem('turnstile_failed'));
        }, 60000);
        tokenWaiter = {
          resolve: function (v) { clearTimeout(timer); resolve(v); },
          reject: function (e) { clearTimeout(timer); reject(e); }
        };
      });
    });
  }

  function request(path, options, timeout) {
    var controller = new AbortController();
    var timer = setTimeout(function () { controller.abort(); }, timeout || 15000);
    var opts = {
      method: options.method || 'GET',
      headers: options.headers || {},
      credentials: 'omit',
      cache: 'no-store',
      signal: controller.signal
    };
    if (options.body !== undefined) {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(options.body);
    }
    if (options.session) opts.headers.Authorization = 'Bearer ' + options.session.session_token;
    return fetch(API + path, opts).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (data) {
        if (!r.ok) {
          var e = problem(data.error || (r.status === 429 ? 'rate_limited' : r.status === 401 ? 'invalid_session' : 'http_' + r.status), data.message);
          e.status = r.status;
          e.telegram = data.telegram_url;
          throw e;
        }
        return data;
      });
    }, function () {
      throw problem(controller.signal.aborted ? 'timed_out' : 'network');
    }).finally(function () { clearTimeout(timer); });
  }

  function ensureSession() {
    if (!consent.checked) return Promise.reject(problem('consent_required'));
    if (valid()) return Promise.resolve(session);
    save(null);
    status.textContent = 'Проверяем, что вы не бот…';
    return getToken().then(function (value) {
      if (!consent.checked) throw problem('consent_required');
      token = '';
      status.textContent = 'Отправляем сообщение…';
      return request('/api/web-session', { method: 'POST', body: { turnstile_token: value } });
    }).then(function (data) {
      if (!data || typeof data.session_id !== 'string' || typeof data.session_token !== 'string' ||
          typeof data.expires_at !== 'number') throw problem('invalid_response');
      if (!consent.checked) throw problem('consent_required');
      save({ session_id: data.session_id, session_token: data.session_token, expires_at: data.expires_at });
      removeTurnstile();
      return session;
    }).catch(function (e) {
      if (consent.checked && widgetId !== null) resetTurnstile();
      throw e;
    });
  }
  function expired(e) {
    return e && (e.status === 401 || (e.status === 403 && e.code === 'invalid_session'));
  }
  function postMessage(text, retried) {
    return ensureSession().then(function (s) {
      if (!consent.checked) throw problem('consent_required');
      status.textContent = 'Отправляем сообщение…';
      return request('/api/web-chat', {
        method: 'POST',
        session: s,
        body: {
          session_id: s.session_id,
          message: text,
          page_url: window.location.origin + window.location.pathname,
          consent: true
        }
      }).then(function (data) {
        if (!data || typeof data.job_id !== 'string') throw problem('invalid_response');
        var ts = Date.now();
        storeJob({ job_id: data.job_id, text: text, ts: ts });
        return { session: s, data: data, ts: ts };
      }).catch(function (e) {
        if (expired(e)) {
          save(null);
          if (!retried && consent.checked) return postMessage(text, true);
        }
        throw e;
      });
    });
  }
  var JOB_KEY = 'palpo_maya_web_job';
  function storeJob(job) {
    try {
      if (job) sessionStorage.setItem(JOB_KEY, JSON.stringify(job));
      else sessionStorage.removeItem(JOB_KEY);
    } catch (e) {}
  }
  var starters = el('starters');
  var acceptedConsent = el('accepted');
  function markStarted() {
    if (starters) { starters.remove(); starters = null; }
    if (consent.checked) {
      el('note').hidden = true;
      consent.closest('.maya-consent').hidden = true;
      acceptedConsent.hidden = false;
    }
  }

  function poll(job) {
    var started = typeof job.ts === 'number' ? job.ts : Date.now();
    var elapsed = Math.max(0, Date.now() - started);
    // A restored job gets at least one immediate status check.
    var deadline = Date.now() + Math.max(job.restored ? 3000 : 0, 45000 - elapsed);
    var failures = 0;
    status.textContent = 'Майя печатает ответ…';
    if (elapsed >= 22000) status.textContent = 'Ответ чуть задерживается - ещё несколько секунд, или можно перейти в Telegram';
    else if (elapsed >= 10000) status.textContent = 'Уточняю детали - ещё пару секунд...';
    scrollDown();
    return new Promise(function (resolvePromise, rejectPromise) {
      var finished = false, progress10 = null, progress22 = null, pollTimer = null;
      function finish() {
        finished = true;
        clearTimeout(progress10);
        clearTimeout(progress22);
        clearTimeout(pollTimer);
        storeJob(null);
      }
      function resolve(value) {
        if (finished) return;
        finish();
        resolvePromise(value);
      }
      function reject(e) {
        if (finished) return;
        finish();
        rejectPromise(e);
      }
      if (elapsed < 10000) progress10 = setTimeout(function () {
        if (!finished) status.textContent = 'Уточняю детали - ещё пару секунд...';
      }, 10000 - elapsed);
      if (elapsed < 22000) progress22 = setTimeout(function () {
        if (!finished) status.textContent = 'Ответ чуть задерживается - ещё несколько секунд, или можно перейти в Telegram';
      }, 22000 - elapsed);
      function next(ms) {
        if (finished) return;
        var remaining = deadline - Date.now();
        if (remaining <= 0) { reject(problem('timed_out')); return; }
        var delay = typeof ms === 'number' && ms >= 1000 && ms <= 10000 ? ms : 2500;
        pollTimer = setTimeout(check, Math.min(delay, remaining));
      }
      function check() {
        if (finished) return;
        var remaining = deadline - Date.now();
        if (remaining <= 0) { reject(problem('timed_out')); return; }
        var query = '?session_id=' + encodeURIComponent(job.session.session_id) +
          '&job_id=' + encodeURIComponent(job.data.job_id);
        request('/api/web-chat/status' + query, { session: job.session }, Math.min(10000, remaining))
          .then(function (data) {
            if (finished) return;
            failures = 0;
            if (data.status === 'done') {
              var reply = typeof data.reply === 'string' && data.reply ? data.reply : data.reply_text;
              if (typeof reply !== 'string' || !reply) { reject(problem('invalid_response')); return; }
              resolve(reply);
            } else if (data.status === 'pending') {
              next(data.poll_ms);
            } else if (data.status === 'timed_out') {
              var e = problem('timed_out');
              e.telegram = data.telegram_url;
              reject(e);
            } else {
              reject(problem('invalid_response'));
            }
          }).catch(function (e) {
            if (finished) return;
            if (expired(e)) { save(null); reject(problem('invalid_session')); return; }
            if ((e.code === 'network' || e.code === 'timed_out' || e.status >= 500) &&
                e.code !== 'web_chat_disabled' && failures < 2 && Date.now() < deadline) {
              failures++;
              next(2500);
              return;
            }
            reject(e);
          });
      }
      if (job.restored) pollTimer = setTimeout(check, 0);
      else next(job.data.poll_ms);
    });
  }

  form.addEventListener('submit', function (event) {
    event.preventDefault();
    if (busy) return;
    var text = input.value.trim();
    if (!consent.checked) { status.textContent = explain(problem('consent_required')); consent.focus(); return; }
    if (!text) return;
    if (Array.from(text).length > 500) { status.textContent = explain(problem('message_too_long')); return; }
    if (lastSent && Date.now() - lastSent < 6000) {
      status.textContent = explain(problem('too_fast'));
      return;
    }
    busy = true;
    update();
    telegram.href = TG;
    var accepted = false;
    postMessage(text).then(function (job) {
      accepted = true;
      lastSent = job.ts;
      add(text, 'user');
      log.lastElementChild.setAttribute('data-job-id', job.data.job_id);
      markStarted();
      if (input.value.trim() === text) { input.value = ''; resizeInput(); }
      return poll(job);
    }).then(function (reply) {
      status.textContent = '';
      add(reply, 'assistant');
    }).catch(function (e) {
      status.textContent = '';
      telegram.href = safeTelegram(e && e.telegram);
      add(explain(e), 'notice');
      if (!accepted && !input.value) input.value = text;
    }).finally(function () {
      busy = false;
      update();
      schedule();
    });
  });
  function resizeInput() {
    input.style.height = '44px';
    if (input.value) input.style.height = Math.min(88, Math.max(44, input.scrollHeight + 2)) + 'px';
  }
  input.addEventListener('input', function () { resizeInput(); update(); });
  input.addEventListener('keydown', function (e) {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !mobile.matches) {
      e.preventDefault();
      if (!send.disabled) form.requestSubmit();
    }
  });
  consent.addEventListener('change', function () {
    update();
    if (consent.checked) {
      status.textContent = '';
      if (!valid()) prepareTurnstile().catch(function (e) { status.textContent = explain(e); });
    } else {
      save(null);
      clearChallengeTimer();
      clearChallengeStatus();
      if (tokenWaiter) {
        var w = tokenWaiter;
        tokenWaiter = null;
        w.reject(problem('consent_required'));
      }
      removeTurnstile();
    }
    schedule();
  });

  function overlap(a, b, gap) {
    gap = gap || 0;
    return a.left < b.right + gap && a.right > b.left - gap &&
      a.top < b.bottom + gap && a.bottom > b.top - gap;
  }
  function contacts() {
    var result = [];
    var nodes = document.querySelectorAll('a[href^="tel:"], a[href^="viber:"], a[href*="t.me/aleksei_massage_minsk"], .actions .btn, .sticky a');
    for (var i = 0; i < nodes.length; i++) {
      var n = nodes[i];
      if (root.contains(n)) continue;
      var r = n.getBoundingClientRect();
      if (r.width && r.height && r.bottom > 0 && r.top < window.innerHeight &&
          r.right > 0 && r.left < window.innerWidth) result.push(r);
    }
    return result;
  }
  function layout() {
    frame = 0;
    root.classList.remove('maya-avoid', 'maya-left');
    root.style.bottom = '';
    panel.style.height = '';
    var vv = window.visualViewport;
    var viewTop = vv ? vv.offsetTop : 0;
    var viewBottom = vv ? vv.offsetTop + vv.height : window.innerHeight;
    var bottomLimit = viewBottom;
    if (sticky && getComputedStyle(sticky).display !== 'none') {
      var sr = sticky.getBoundingClientRect();
      if (sr.height) bottomLimit = Math.min(bottomLimit, window.innerHeight - sr.height);
    }
    var bottom = mobile.matches ? window.innerHeight - bottomLimit + 10 : 20;
    if (!mobile.matches && vv && vv.height < window.innerHeight) bottom += window.innerHeight - viewBottom;
    root.style.bottom = Math.max(10, bottom) + 'px';
    var topLimit = 10 + viewTop;
    if (header) {
      var hr = header.getBoundingClientRect();
      if (hr.bottom > 0) topLimit = Math.max(topLimit, hr.bottom + 10);
    }
    var list = contacts();

    if (!panel.hidden) {
      var available = window.innerHeight - bottom - topLimit;
      var desired = Math.min(680, available);
      panel.style.height = Math.max(180, desired) + 'px';
      return;
    }

    var lr = launch.getBoundingClientRect();
    if (!list.some(function (r) { return overlap(lr, r, 6); })) return;
    var width = lr.width, height = lr.height;
    var positions = [];
    var right = window.innerWidth - (mobile.matches ? 12 : 20);
    var left = mobile.matches ? 12 : 20;
    var base = window.innerHeight - bottom;
    positions.push({ left: left, bottom: base, side: 'left' });
    list.forEach(function (r) {
      positions.push({ left: right - width, bottom: r.top - 10, side: 'right' });
      positions.push({ left: left, bottom: r.top - 10, side: 'left' });
    });
    for (var i = 0; i < positions.length; i++) {
      var p = positions[i];
      var rect = { left: p.left, right: p.left + width, top: p.bottom - height, bottom: p.bottom };
      if (rect.top < topLimit || rect.bottom > base + 1) continue;
      if (!list.some(function (r) { return overlap(rect, r, 6); })) {
        if (p.side === 'left') root.classList.add('maya-left');
        if (p.side === 'left' && !mobile.matches) root.style.right = 'auto';
        root.style.left = p.side === 'left' ? left + 'px' : '';
        root.style.right = p.side === 'left' ? 'auto' : '';
        root.style.bottom = (window.innerHeight - p.bottom) + 'px';
        return;
      }
    }
    root.classList.add('maya-avoid');
  }
  function schedule() {
    if (!frame) frame = window.requestAnimationFrame(runLayout);
  }
  function runLayout() {
    root.style.left = '';
    root.style.right = '';
    layout();
    panel.classList.toggle('maya-compact', !panel.hidden && panel.getBoundingClientRect().height < 500);
  }

  function openPanel() {
    panel.hidden = false;
    launch.hidden = true;
    launch.setAttribute('aria-expanded', 'true');
    root.classList.add('maya-open');
    if (frame) { cancelAnimationFrame(frame); frame = 0; }
    runLayout();
    close.focus({ preventScroll: true });
    if (consent.checked && !valid()) prepareTurnstile().catch(function (e) { status.textContent = explain(e); });
  }
  function closePanel() {
    clearChallengeTimer();
    clearChallengeStatus();
    panel.hidden = true;
    launch.hidden = false;
    launch.setAttribute('aria-expanded', 'false');
    root.classList.remove('maya-open');
    runLayout();
    launch.focus({ preventScroll: true });
  }
  launch.addEventListener('click', openPanel);
  close.addEventListener('click', closePanel);
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && !panel.hidden) closePanel();
  });
  window.addEventListener('scroll', schedule, { passive: true });
  window.addEventListener('resize', schedule);
  window.addEventListener('load', schedule);
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', schedule);
    window.visualViewport.addEventListener('scroll', schedule);
  }
  if (sticky) sticky.addEventListener('transitionend', schedule);
  if (window.ResizeObserver) new ResizeObserver(schedule).observe(document.body);
  if (starters) {
    starters.addEventListener('click', function (e) {
      var button = e.target.closest('button[data-maya-starter]');
      if (!button || !starters || !starters.contains(button)) return;
      input.value = button.textContent.trim();
      resizeInput();
      update();
      input.focus({ preventScroll: true });
    });
  }

  function restoreJob() {
    var saved = null;
    try { saved = JSON.parse(sessionStorage.getItem(JOB_KEY) || 'null'); } catch (e) {}
    if (!saved) { storeJob(null); return; }
    var age = Date.now() - saved.ts;
    if (!valid() || typeof saved.job_id !== 'string' || !saved.job_id ||
        typeof saved.text !== 'string' || typeof saved.ts !== 'number' ||
        age < 0 || age >= 60000 || saved.job_id.split('.')[0] !== session.session_id) {
      storeJob(null);
      return;
    }
    // This pending message was accepted only after the visitor gave consent.
    consent.checked = true;
    var shown = false;
    var messages = log.querySelectorAll('.maya-user');
    for (var i = 0; i < messages.length; i++) {
      if (messages[i].getAttribute('data-job-id') === saved.job_id) shown = true;
    }
    if (!shown) {
      add(saved.text, 'user');
      log.lastElementChild.setAttribute('data-job-id', saved.job_id);
    }
    markStarted();
    busy = true;
    lastSent = saved.ts;
    panel.hidden = false;
    launch.hidden = true;
    launch.setAttribute('aria-expanded', 'true');
    root.classList.add('maya-open');
    update();
    runLayout();
    poll({
      session: session,
      data: { job_id: saved.job_id, poll_ms: 2500 },
      ts: saved.ts,
      restored: true
    }).then(function (reply) {
      status.textContent = '';
      add(reply, 'assistant');
    }).catch(function (e) {
      status.textContent = '';
      telegram.href = safeTelegram(e && e.telegram);
      add(explain(e), 'notice');
    }).finally(function () {
      busy = false;
      update();
      schedule();
    });
  }

  root.hidden = false;
  update();
  runLayout();
  restoreJob();
})();
