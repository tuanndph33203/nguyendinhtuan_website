(() => {
  'use strict';

  const DATA = window.MARGIN_DATA;
  if (!DATA) return;

  const hasGSAP = typeof window.gsap !== 'undefined';
  const hasScrollTrigger = typeof window.ScrollTrigger !== 'undefined';
  const hasObserver = typeof window.Observer !== 'undefined';

  if (hasGSAP && hasScrollTrigger) {
    window.gsap.registerPlugin(window.ScrollTrigger);
    if (hasObserver) {
      window.gsap.registerPlugin(window.Observer);
    }
  }

  /* ------------------------------------------------------------------------
     Adaptive Performance State (auto / high / lite / off)
     - Auto detects weak CPU/RAM, Save-Data, or software WebGL renderer + live FPS watchdog
     - Users can cycle anytime via Footer button or ?perf=high|lite|off
     ------------------------------------------------------------------------ */
  const PERF_KEY = 'margin_perf_mode';
  const VALID_PREF_MODES = ['auto', 'high', 'lite', 'off'];

  function readSavedPrefMode() {
    try {
      const qp = new URLSearchParams(window.location.search).get('perf');
      if (VALID_PREF_MODES.includes(qp)) return qp;
      const saved = localStorage.getItem(PERF_KEY);
      if (VALID_PREF_MODES.includes(saved)) return saved;
      if (localStorage.getItem('margin_motion') === 'reduced') return 'off';
    } catch (e) {}
    return 'auto';
  }

  function detectHardwareTier() {
    try {
      const conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
      if (conn && conn.saveData) return 'lite';
      if (typeof navigator.hardwareConcurrency === 'number' && navigator.hardwareConcurrency > 0 && navigator.hardwareConcurrency <= 4) {
        return 'lite';
      }
      if (typeof navigator.deviceMemory === 'number' && navigator.deviceMemory > 0 && navigator.deviceMemory <= 4) {
        return 'lite';
      }
      const canvas = document.createElement('canvas');
      const gl = canvas.getContext('webgl') || canvas.getContext('experimental-webgl');
      if (!gl) return 'lite';
      const dbg = gl.getExtension('WEBGL_debug_renderer_info');
      if (dbg) {
        const renderer = String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || '');
        if (/swiftshader|llvmpipe|software|basic render|mesa offscreen/i.test(renderer)) {
          return 'lite';
        }
      }
    } catch (e) {}
    return 'high';
  }

  const hardwareTier = detectHardwareTier();
  let prefMode = readSavedPrefMode();
  let perfTier = prefMode === 'high' ? 'high' : prefMode === 'lite' || prefMode === 'off' ? 'lite' : hardwareTier;
  let reducedMotion = prefMode === 'off';

  function syncRootPerfClasses() {
    const root = document.documentElement;
    root.dataset.perf = perfTier;
    root.dataset.perfPref = prefMode;
    root.classList.toggle('perf-lite', perfTier === 'lite');
    root.classList.toggle('reduce-motion', reducedMotion);
  }
  syncRootPerfClasses();

  let lenisInstance = null;
  let lenisTickerCb = null;
  let lenisRafId = null;
  const marqueeTweens = [];
  const marqueeControllers = [];
  const heroScrubTweens = [];
  let videoModalOpen = false;
  let resumeSpiralAfterModal = null;
  let refreshSpiralTier = null;
  let initLenisFn = null;
  let destroyLenisFn = null;
  let syncMotionButtonFn = null;

  function refreshMarqueesState() {
    marqueeControllers.forEach((ctrl) => ctrl.sync());
  }

  function applyRuntimePerformance(nextPref, nextTier, savePref = false) {
    prefMode = VALID_PREF_MODES.includes(nextPref) ? nextPref : 'auto';
    reducedMotion = prefMode === 'off';
    perfTier = nextTier === 'lite' || prefMode === 'lite' || reducedMotion ? 'lite' : nextTier === 'high' || prefMode === 'high' ? 'high' : hardwareTier;
    if (savePref) {
      try {
        localStorage.setItem(PERF_KEY, prefMode);
        localStorage.setItem('margin_motion', reducedMotion ? 'reduced' : 'full');
      } catch (e) {}
    }
    syncRootPerfClasses();
    if (perfTier === 'lite' || reducedMotion) {
      if (destroyLenisFn) destroyLenisFn();
      heroScrubTweens.forEach((tw) => {
        if (tw && tw.scrollTrigger) tw.scrollTrigger.kill();
        if (tw && tw.kill) tw.kill();
      });
      heroScrubTweens.length = 0;
    } else if (initLenisFn) {
      initLenisFn();
    }
    refreshMarqueesState();
    if (refreshSpiralTier) refreshSpiralTier();
    if (syncMotionButtonFn) syncMotionButtonFn();
  }

  /* ------------------------------------------------------------------------
     1. DOM Renderers
     ------------------------------------------------------------------------ */
  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function renderHeroTOC() {
    const container = document.getElementById('hero-toc');
    if (!container) return;
    const works = Array.isArray(DATA.workHistory) && DATA.workHistory.length ? DATA.workHistory : DATA.stories;
    container.innerHTML = works
      .map(
        (w) => `
      <li class="toc-item relative pb-2 lg:pb-3">
        <button type="button" ${w.company ? `data-work-id="${escapeHtml(w.id)}"` : `data-story-id="${escapeHtml(w.id)}"`}
          class="w-full flex items-baseline justify-between gap-4 text-left text-sm lg:text-base cursor-pointer group hover:text-[var(--theme-primary-aa)] transition-colors">
          <span class="font-mono-tech text-xs text-[var(--ink-muted)] w-10 shrink-0">${escapeHtml(w.index)}</span>
          <span class="flex-1 group-hover:translate-x-1.5 transition-transform duration-300">${escapeHtml(w.title)}</span>
          <span class="font-mono-tech text-xs text-[var(--ink-primary)] shrink-0">${escapeHtml(w.period || w.readTime)}</span>
        </button>
        <span class="toc-line absolute bottom-0 left-0 w-full h-px bg-[var(--ink-primary)]"></span>
      </li>`
      )
      .join('');
  }

  function renderStories() {
    const leadSlot = document.getElementById('lead-story-slot');
    const tableSlot = document.getElementById('stories-table-slot');
    if (!leadSlot || !tableSlot || !DATA.stories.length) return;

    const renderHighlights = (items, compact = false) => {
      if (!Array.isArray(items) || !items.length) return '';
      return `<ul class="space-y-1.5 ${compact ? 'mt-3 text-xs lg:text-[13px]' : 'mt-4 text-sm'} text-[var(--ink-body)]">
        ${items
          .map(
            (item) => `<li class="flex items-start gap-2">
              <span class="mt-1.5 w-1.5 h-1.5 rounded-full shrink-0" style="background-color: var(--theme-primary);"></span>
              <span>${escapeHtml(item)}</span>
            </li>`
          )
          .join('')}
      </ul>`;
    };

    const lead = DATA.stories[0];
    leadSlot.innerHTML = `
      <div class="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-10 items-stretch">
        <div class="lg:col-span-5 flex flex-col justify-between">
          <div>
            <div class="flex items-center gap-3 mb-5">
              <span class="font-mono-tech text-xs tracking-[0.06em] text-[var(--ink-primary)]">${escapeHtml(lead.index)} · ${escapeHtml(lead.readTime)}</span>
              <span class="px-2 py-0.5 rounded-[3px] font-mono-tech text-[11px] tracking-[0.06em] uppercase text-[var(--theme-primary-on)]"
                    style="background-color: ${escapeHtml(lead.topicColor)};">${escapeHtml(lead.topic)}</span>
            </div>
            <h3 class="text-[clamp(1.625rem,3.4vw,3.85rem)] font-normal leading-[1.08] tracking-[-0.03em] mb-4">
              <button type="button" data-story-id="${escapeHtml(lead.id)}" class="text-left cursor-pointer hover:text-[var(--theme-primary-aa)] transition-colors">
                ${escapeHtml(lead.title)}
              </button>
            </h3>
            <p class="text-[var(--text-p)] leading-relaxed text-[var(--ink-body)] max-w-md">
              ${escapeHtml(lead.excerpt)}
            </p>
            ${renderHighlights(lead.highlights, false)}
          </div>

          <div class="mt-7 pt-4">
            <button type="button" data-story-id="${escapeHtml(lead.id)}"
              class="story-lead-trigger inline-flex items-center gap-2 text-2xl font-light cursor-pointer hover:text-[var(--theme-primary-aa)] transition-colors"
              aria-label="Xem chi tiết dự án: ${escapeHtml(lead.title)}">
              <span class="story-plus-icon">+</span>
              <span class="font-mono-tech text-[11px] tracking-[0.08em] uppercase underline underline-offset-4">Xem chi tiết</span>
            </button>
            <p class="text-xs text-[var(--ink-muted)] mt-3">${escapeHtml(lead.credits)}</p>
          </div>
        </div>

        <div class="lg:col-span-7">
          <button type="button" data-story-id="${escapeHtml(lead.id)}" class="js-lead-photo-reveal block w-full h-full overflow-hidden rounded-xl border border-[var(--border-subtle)] cursor-pointer group" aria-label="Mở ${escapeHtml(lead.title)}">
            <img src="${escapeHtml(lead.image)}" alt="${escapeHtml(lead.imageAlt)}"
                 class="story-media-img w-full aspect-video object-cover group-hover:scale-[1.04] transition-transform duration-500 ease-out" loading="lazy" decoding="async" />
          </button>
        </div>
      </div>
    `;

    tableSlot.innerHTML = DATA.stories
      .slice(1)
      .map(
        (s) => `
      <article class="story-row-grid js-story-row border-b border-[var(--ink-primary)]">
        <span class="hairline-y js-draw-vline" aria-hidden="true"></span>
        <div class="min-w-0 pt-5 pb-3 lg:py-9 lg:pr-7 flex flex-col gap-3">
          <div class="flex items-baseline justify-between gap-3 whitespace-nowrap">
            <span class="text-2xl lg:text-3xl font-normal leading-none tracking-tight">${escapeHtml(s.index)}</span>
            <span class="font-mono-tech text-xs lg:text-sm text-[var(--ink-muted)]">${escapeHtml(s.readTimeLower)}</span>
          </div>
          <button type="button" data-story-id="${escapeHtml(s.id)}" class="block w-full aspect-[16/10] overflow-hidden rounded-lg border border-[var(--border-subtle)] cursor-pointer group">
            <img src="${escapeHtml(s.image)}" alt="${escapeHtml(s.imageAlt)}" class="story-media-img w-full h-full object-cover group-hover:scale-105 transition-transform duration-300" loading="lazy" decoding="async" />
          </button>
        </div>

        <div class="min-w-0 pt-1 pb-6 lg:py-9 lg:pl-8 grid grid-cols-1 md:grid-cols-2 gap-3.5 md:gap-6 items-start">
          <div class="min-w-0 flex flex-col justify-between h-full gap-2.5 md:gap-5">
            <h3 class="text-[var(--text-h3)] font-normal leading-[1.15] tracking-[-0.025em]">
              <button type="button" data-story-id="${escapeHtml(s.id)}" class="text-left cursor-pointer hover:text-[var(--theme-primary-aa)] transition-colors">
                ${escapeHtml(s.title)}
              </button>
            </h3>
            <div>
              <span class="inline-block px-2 py-0.5 rounded-[3px] font-mono-tech text-[11px] tracking-[0.06em] uppercase text-[var(--theme-primary-on)]"
                    style="background-color: ${escapeHtml(s.topicColor)};">${escapeHtml(s.topic)}</span>
            </div>
          </div>

          <div class="min-w-0 flex flex-col justify-between h-full gap-4">
            <div>
              <p class="text-[var(--text-p)] leading-relaxed text-[var(--ink-body)]">
                ${escapeHtml(s.excerpt)}
              </p>
              ${renderHighlights(s.highlights, true)}
            </div>
            <div class="flex items-center justify-between gap-4 pt-2">
              <p class="text-xs text-[var(--ink-muted)]">${escapeHtml(s.credits)}</p>
              <button type="button" data-story-id="${escapeHtml(s.id)}" class="arrow-shift font-mono-tech text-[11px] tracking-[0.08em] uppercase underline underline-offset-4 cursor-pointer hover:text-[var(--theme-primary-aa)] inline-flex items-center gap-1 shrink-0">
                <span>Xem</span>
                <span class="arrow-right inline-block" aria-hidden="true">→</span>
              </button>
            </div>
          </div>
        </div>
      </article>`
      )
      .join('');
  }

  function renderTopics() {
    const grid = document.getElementById('topics-grid');
    if (!grid) return;
    grid.innerHTML = DATA.topics
      .map((t) => {
        const phrases = String(t.count || '')
          .split(' · ')
          .map((p) => p.trim())
          .filter(Boolean);
        const subHtml = phrases
          .map((phrase, idx) => {
            const cls = phrase.length <= 16 ? 'topic-phrase inline-flex items-center gap-1' : 'inline';
            const dot =
              idx === 0
                ? `<span class="topic-dot w-2 h-2 rounded-full inline-block shrink-0" style="background-color: ${escapeHtml(t.dot)};"></span>`
                : '';
            const sep = idx > 0 ? '<span class="opacity-60" aria-hidden="true">·</span>' : '';
            return `${sep}<span class="${cls}">${dot}<span>${escapeHtml(phrase)}</span></span>`;
          })
          .join('');
        return `
      <button type="button" class="topic-cell ${escapeHtml(t.cls)}" data-topic-filter="${escapeHtml(t.key)}" aria-pressed="false">
        <span class="topic-arrow" aria-hidden="true">↗</span>
        <span class="topic-cell-label text-[clamp(1rem,3.8vw,1.25rem)] md:text-[clamp(1.5rem,2.1vw,2.5rem)] font-normal tracking-[-0.025em] leading-tight">${escapeHtml(t.key)}</span>
        <span class="topic-sub mt-1.5 md:mt-2 inline-flex flex-wrap items-center justify-center gap-x-1.5 gap-y-0.5 font-mono-tech uppercase opacity-80">
          ${subHtml}
        </span>
      </button>`;
      })
      .join('');
  }

  function renderSpiralCards() {
    const drum = document.getElementById('spiral-drum');
    if (!drum) return;

    drum.innerHTML = DATA.spiralCards
      .map((card, idx) => {
        const badgeTextColor = card.badgeText || 'var(--theme-primary-on)';
        const badgeBg = card.badgeColor || 'var(--theme-primary)';
        const desc = card.shortDesc || card.excerpt || '';
        return `
        <article class="spiral-card"
                 data-spiral-index="${idx}"
                 data-card-id="${escapeHtml(card.id)}"
                 data-topic="${escapeHtml(card.topic)}"
                 role="button" tabindex="0" aria-label="${escapeHtml(card.title)} — ${escapeHtml(card.topic)}">
          <div class="spiral-card-inner bg-[var(--bg-stone)] border border-[var(--border-subtle)]">
            <img src="${escapeHtml(card.image)}" alt="${escapeHtml(card.title)}" class="spiral-card-img w-full h-full object-cover pointer-events-none" loading="lazy" decoding="async" />
            <span class="absolute top-3 left-3 px-2 py-0.5 rounded-[3px] font-mono-tech text-[10px] tracking-[0.08em] uppercase shadow-sm"
                  style="background-color: ${escapeHtml(badgeBg)}; color: ${escapeHtml(badgeTextColor)};">
              ${escapeHtml(card.topic)}
            </span>
            <div class="absolute inset-x-0 bottom-0 p-3 pt-10 bg-gradient-to-t from-black/90 via-black/55 to-transparent text-white">
              <p class="text-sm font-medium leading-tight">${escapeHtml(card.title)}</p>
              ${desc ? `<p class="text-[11px] text-white/80 leading-snug mt-1 line-clamp-2">${escapeHtml(desc)}</p>` : ''}
            </div>
          </div>
        </article>`;
      })
      .join('');
  }

  function renderArchive() {
    const track = document.getElementById('archive-track');
    if (!track) return;
    track.innerHTML = DATA.pastIssues
      .map(
        (issue) => `
      <article class="archive-card" data-issue-number="${escapeHtml(issue.number)}" role="button" tabindex="0" aria-label="Mở hồ sơ ${escapeHtml(issue.number)} ${escapeHtml(issue.title)}">
        <div class="flex flex-wrap items-baseline justify-between gap-2 pb-2 border-b border-[var(--border-subtle)]">
          <div class="flex items-baseline gap-3 sm:gap-5 lg:gap-8">
            <span class="font-mono-tech text-xs sm:text-sm text-[var(--theme-primary-aa)] font-medium">${escapeHtml(issue.number)}</span>
            <span class="text-base sm:text-lg lg:text-xl font-medium tracking-tight">${escapeHtml(issue.title)}</span>
          </div>
          <span class="font-mono-tech text-[10px] lg:text-[11px] tracking-[0.08em] uppercase text-[var(--ink-muted)]">${escapeHtml(issue.date)}</span>
        </div>

        <div class="grid grid-cols-1 sm:grid-cols-12 gap-3 sm:gap-4 flex-1 min-h-0">
          <div class="grid ${issue.coverSecondary ? 'grid-cols-2' : 'grid-cols-1'} gap-2 sm:contents">
            <div class="sm:col-span-6 relative rounded-lg overflow-hidden aspect-[16/10] sm:aspect-auto sm:min-h-[210px] bg-[var(--theme-dark)] border border-[var(--border-subtle)]">
              <img src="${escapeHtml(issue.image)}" alt="${escapeHtml(issue.title)}" class="archive-cover-img w-full h-full object-cover pointer-events-none" loading="lazy" decoding="async" />
              <div class="hidden sm:block archive-bar-dark pointer-events-none absolute inset-x-3 bottom-7 h-5 lg:h-7 bg-[var(--theme-dark)] rounded-sm"></div>
              <div class="hidden sm:block archive-bar-accent pointer-events-none absolute left-3 right-7 bottom-3 h-4 lg:h-6 rounded-sm" style="background-color: ${escapeHtml(issue.accentColor)};"></div>
            </div>
            ${issue.coverSecondary ? `<div class="sm:hidden rounded-lg overflow-hidden aspect-[16/10] border border-[var(--border-subtle)] bg-[var(--bg-stone)]">
              <img src="${escapeHtml(issue.coverSecondary)}" alt="${escapeHtml(issue.title)} preview" class="archive-cover-img w-full h-full object-cover pointer-events-none" loading="lazy" decoding="async" />
            </div>` : ''}
          </div>

          <div class="sm:col-span-6 flex flex-col justify-between gap-2.5 sm:gap-3">
            <div class="space-y-2 sm:space-y-2.5">
              ${issue.coverSecondary ? `<div class="hidden sm:block rounded-md overflow-hidden aspect-[16/9] border border-[var(--border-subtle)] bg-[var(--bg-stone)]">
                <img src="${escapeHtml(issue.coverSecondary)}" alt="${escapeHtml(issue.title)} preview" class="archive-cover-img w-full h-full object-cover pointer-events-none" loading="lazy" decoding="async" />
              </div>` : ''}
              <p class="text-xs sm:text-[13px] lg:text-sm leading-relaxed text-[var(--ink-body)]">${escapeHtml(issue.summary)}</p>
              <ul class="space-y-1 text-xs text-[var(--ink-muted)]">
                ${(issue.highlights || [])
                  .slice(0, 2)
                  .map(
                    (h) => `<li class="flex items-start gap-1.5">
                      <span class="mt-1.5 w-1 h-1 rounded-full shrink-0" style="background-color: ${escapeHtml(issue.accentColor)};"></span>
                      <span class="line-clamp-2">${escapeHtml(h)}</span>
                    </li>`
                  )
                  .join('')}
              </ul>
            </div>
            <div class="flex items-center justify-between pt-2 border-t border-[var(--border-subtle)]">
              <span class="font-mono-tech text-[10px] tracking-[0.06em] uppercase text-[var(--ink-muted)] truncate pr-2">${escapeHtml(issue.techStack)}</span>
              <span class="font-mono-tech text-[11px] tracking-[0.08em] uppercase text-[var(--theme-primary-aa)] shrink-0">Xem chi tiết →</span>
            </div>
          </div>
        </div>
      </article>`
      )
      .join('');
  }

  function renderFooterStrip() {
    const strip = document.getElementById('footer-strip');
    if (!strip) return;
    strip.innerHTML = DATA.footerTiles
      .map((tile, idx) => {
        if (tile.type === 'brand') {
          return `
          <div class="aspect-[4/3] bg-[var(--theme-soft)] p-4 flex flex-col justify-between rounded-[4px] select-none">
            <span class="text-5xl lg:text-6xl font-medium leading-none tracking-tight text-[var(--theme-soft-on)]">${escapeHtml(tile.label)}</span>
            <span class="inline-block w-fit bg-[var(--theme-dark)] text-[var(--theme-dark-on)] px-2 py-0.5 font-mono-tech text-[10px] tracking-[0.08em]">${escapeHtml(tile.sub)}</span>
          </div>`;
        }
        return `
        <button type="button" data-strip-idx="${idx}" class="aspect-[4/3] overflow-hidden rounded-[4px] bg-[var(--bg-stone)] cursor-pointer group p-0 border-0 text-left" aria-label="Preview ${escapeHtml(tile.alt)}">
          <img src="${escapeHtml(tile.image)}" alt="${escapeHtml(tile.alt)}" class="w-full h-full object-cover pointer-events-none group-hover:scale-105 transition-transform duration-500" loading="lazy" decoding="async" />
        </button>`;
      })
      .join('');
  }

  /* ------------------------------------------------------------------------
     2. Preloader -> Hero Choreography (Matches Reference Video Sequencing)
     ------------------------------------------------------------------------ */
  function forceHeroVisible() {
    const preloader = document.getElementById('preloader');
    if (preloader) preloader.classList.add('is-done');
    const nav = document.getElementById('header-nav');
    if (nav) nav.style.clipPath = 'inset(0 0% 0 0)';
    const photoWrap = document.getElementById('hero-photo-reveal');
    if (photoWrap) photoWrap.style.clipPath = 'inset(0% 0% 0% 0%)';
    const photoImg = document.getElementById('hero-photo-img');
    if (photoImg) photoImg.style.transform = '';
    document.querySelectorAll('.hero-reveal').forEach((el) => {
      el.style.transform = 'translateY(0)';
    });
    document.querySelectorAll('.hero-frame-part').forEach((el) => {
      el.style.opacity = '1';
      el.style.transform = 'scale(1)';
    });
    const ctaCorner = document.getElementById('hero-cta-corner');
    if (ctaCorner) {
      ctaCorner.style.opacity = '1';
      ctaCorner.style.transform = 'none';
    }
    document.querySelectorAll('.toc-line').forEach((el) => {
      el.style.transform = 'scaleX(1)';
    });
  }

  function runPreloader() {
    const preloader = document.getElementById('preloader');
    const countEl = document.getElementById('preloader-count');
    const barEl = document.getElementById('preloader-bar');
    if (!preloader || !countEl || !barEl) return;

    let introSeen = false;
    try {
      introSeen = sessionStorage.getItem('portfolio_intro_seen') === '1';
    } catch (e) {}

    let completed = false;
    const hardTimeout = setTimeout(() => {
      if (!completed) {
        completed = true;
        forceHeroVisible();
      }
    }, 1500);

    if (introSeen || reducedMotion || !hasGSAP) {
      completed = true;
      clearTimeout(hardTimeout);
      forceHeroVisible();
      return;
    }

    const g = window.gsap;

    // Set initial choreography states for Hero elements
    g.set('#header-nav', { clipPath: 'inset(0 100% 0 0)' });
    g.set('.hero-reveal', { yPercent: 112 });
    g.set('#hero-eyebrow, #hero-cta-link', { opacity: 0, y: 14 });
    g.set('#hero-photo-reveal', { clipPath: 'inset(100% 0% 0% 0%)' });
    g.set('#hero-photo-img', { scale: 1.12 });

    // Pink frame edges draw in sequence
    g.set('.hero-frame-top, .hero-frame-bottom', { scaleX: 0, transformOrigin: 'left center' });
    g.set('.hero-frame-left, .hero-frame-right', { scaleY: 0, transformOrigin: 'top center' });
    g.set('.hero-frame-notch-tl, .hero-frame-corner-tr', { scale: 0, transformOrigin: 'left top' });
    g.set('.hero-frame-notch-br, .hero-frame-corner-bl', { scale: 0, transformOrigin: 'right bottom' });
    g.set('#hero-cta-corner', { opacity: 0, y: 10 });
    g.set('#hero-toc .toc-item', { opacity: 0, y: 12 });

    const countState = { val: 0 };
    const tl = g.timeline({
      onComplete: () => {
        completed = true;
        clearTimeout(hardTimeout);
        preloader.classList.add('is-done');
        try {
          sessionStorage.setItem('portfolio_intro_seen', '1');
        } catch (e) {}
        if (hasScrollTrigger) window.ScrollTrigger.refresh();
      },
    });

    // 1. Preloader 00 -> 100 + tri-color progress bar
    tl.to(countState, {
      val: 100,
      duration: 0.35,
      ease: 'power2.inOut',
      onUpdate: () => {
        const v = Math.round(countState.val);
        countEl.textContent = String(v).padStart(2, '0');
        barEl.style.transform = `scaleX(${Math.max(0.05, v / 100)})`;
      },
    })
      // 2. Bar collapses downward & number drops away
      .set(barEl, { transformOrigin: 'bottom center' })
      .to(barEl, { scaleY: 0, duration: 0.18, ease: 'expo.inOut' }, '+=0.03')
      .to(countEl, { y: 36, opacity: 0, duration: 0.16, ease: 'power2.in' }, '<')
      .to(preloader, { opacity: 0, duration: 0.16, ease: 'power2.out' }, '-=0.06')
      .add(() => {
        preloader.classList.add('is-done');
        try {
          sessionStorage.setItem('portfolio_intro_seen', '1');
        } catch (e) {}
      })
      // 3. Header wipes left-to-right + Hero Display slides out of line mask
      .to('#header-nav', { clipPath: 'inset(0 0% 0 0)', duration: 0.4, ease: 'expo.out' }, '-=0.12')
      .to('#hero-eyebrow', { opacity: 1, y: 0, duration: 0.32, ease: 'power3.out' }, '-=0.25')
      .to('.hero-reveal', { yPercent: 0, duration: 0.48, stagger: 0.06, ease: 'power3.out' }, '-=0.25')
      .to('#hero-cta-link', { opacity: 1, y: 0, duration: 0.34, ease: 'power3.out' }, '-=0.28')
      // 4. Right Photo Curtain Wipe + Subtle Zoom Out
      .to('#hero-photo-reveal', { clipPath: 'inset(0% 0% 0% 0%)', duration: 0.55, ease: 'expo.inOut' }, '-=0.42')
      .to('#hero-photo-img', { scale: 1, duration: 0.65, ease: 'power3.out' }, '<')
      // 5. Overlay Frame Draws Piece by Piece
      .to('.hero-frame-top', { scaleX: 1, duration: 0.28, ease: 'power3.out' }, '-=0.32')
      .to('.hero-frame-notch-tl, .hero-frame-corner-tr', { scale: 1, duration: 0.24, ease: 'power3.out' }, '-=0.18')
      .to('.hero-frame-left, .hero-frame-right', { scaleY: 1, duration: 0.32, stagger: 0.05, ease: 'power3.out' }, '-=0.2')
      .to('.hero-frame-bottom', { scaleX: 1, duration: 0.28, ease: 'power3.out' }, '-=0.2')
      .to('.hero-frame-notch-br, .hero-frame-corner-bl', { scale: 1, duration: 0.24, ease: 'power3.out' }, '-=0.16')
      .to('#hero-cta-corner', { opacity: 1, y: 0, duration: 0.28, ease: 'power2.out' }, '-=0.12')
      // 6. Staggered TOC Rows + Drawing Lines
      .to('#hero-toc .toc-item', { opacity: 1, y: 0, duration: 0.3, stagger: 0.06, ease: 'power2.out' }, '-=0.35')
      .to('.toc-line', { scaleX: 1, duration: 0.4, stagger: 0.08, ease: 'power3.out' }, '-=0.28');
  }

  /* ------------------------------------------------------------------------
     3. Lenis Smooth Scroll, Velocity-Reactive Marquees & GSAP Scroll Reveals
     ------------------------------------------------------------------------ */
  function setupMarquees() {
    const tracks = Array.from(document.querySelectorAll('.js-marquee-track'));
    if (!tracks.length) return;

    tracks.forEach((tr, idx) => {
      const band = tr.parentElement;
      const ctrl = {
        band,
        track: tr,
        tween: null,
        inView: true,
        hovered: false,
        ensureTween() {
          if (this.tween || !hasGSAP) return this.tween;
          this.tween = window.gsap.to(this.track, {
            xPercent: -50,
            duration: idx === 0 ? 26 : 22,
            ease: 'none',
            repeat: -1,
            paused: true,
          });
          marqueeTweens.push(this.tween);
          return this.tween;
        },
        sync() {
          const active = !reducedMotion && !videoModalOpen && this.inView && !this.hovered;
          if (perfTier === 'high' && hasGSAP && !reducedMotion) {
            this.track.classList.remove('is-css-marquee');
            if (this.band) this.band.classList.remove('is-offscreen');
            const tw = this.ensureTween();
            if (tw) {
              if (active) tw.play();
              else tw.pause();
            }
          } else {
            if (this.tween) {
              this.tween.pause();
              window.gsap.set(this.track, { clearProps: 'transform' });
            }
            if (!reducedMotion) {
              this.track.classList.add('is-css-marquee');
              if (this.band) this.band.classList.toggle('is-offscreen', !this.inView || videoModalOpen);
            } else {
              this.track.classList.remove('is-css-marquee');
              if (this.band) this.band.classList.add('is-offscreen');
            }
          }
        },
      };

      marqueeControllers.push(ctrl);

      if (band) {
        band.addEventListener('pointerenter', () => {
          ctrl.hovered = true;
          ctrl.sync();
        });
        band.addEventListener('pointerleave', () => {
          ctrl.hovered = false;
          ctrl.sync();
        });
      }
      ctrl.sync();
    });

    if ('IntersectionObserver' in window) {
      const io = new IntersectionObserver(
        (entries) => {
          entries.forEach((entry) => {
            const ctrl = marqueeControllers.find((c) => c.band === entry.target);
            if (!ctrl) return;
            ctrl.inView = Boolean(entry.isIntersecting);
            ctrl.sync();
          });
        },
        { rootMargin: '120px 0px' }
      );
      marqueeControllers.forEach((c) => c.band && io.observe(c.band));
    }
  }

  function setupScrollEffects() {
    function destroyLenis() {
      if (lenisTickerCb && hasGSAP) {
        window.gsap.ticker.remove(lenisTickerCb);
        lenisTickerCb = null;
      }
      if (lenisRafId !== null) {
        cancelAnimationFrame(lenisRafId);
        lenisRafId = null;
      }
      if (lenisInstance) {
        try {
          lenisInstance.destroy();
        } catch (e) {}
        lenisInstance = null;
      }
    }

    function initLenis() {
      const isFinePointer = !!(window.matchMedia && window.matchMedia('(pointer: fine)').matches);
      if (lenisInstance || perfTier !== 'high' || reducedMotion || !isFinePointer || typeof window.Lenis === 'undefined') {
        return;
      }
      lenisInstance = new window.Lenis({
        duration: 0.9,
        easing: (t) => Math.min(1, 1.001 - Math.pow(2, -10 * t)),
        smoothWheel: true,
      });

      let velResetTimer = null;
      let lastBoost = 1;
      lenisInstance.on('scroll', (e) => {
        if (hasScrollTrigger) window.ScrollTrigger.update();

        // Velocity-reactive marquee speed boost (quantized direct update without per-frame tween churn)
        if (hasGSAP && perfTier === 'high' && marqueeTweens.length) {
          const boost = Math.min(2.6, 1 + Math.abs(e.velocity || 0) * 0.045);
          if (Math.abs(boost - lastBoost) > 0.08) {
            lastBoost = boost;
            marqueeTweens.forEach((tw) => {
              if (!tw.paused()) tw.timeScale(boost);
            });
          }
          clearTimeout(velResetTimer);
          velResetTimer = setTimeout(() => {
            lastBoost = 1;
            marqueeTweens.forEach((tw) => {
              if (!tw.paused()) {
                window.gsap.to(tw, { timeScale: 1, duration: 0.55, ease: 'power2.out', overwrite: 'auto' });
              }
            });
          }, 160);
        }
      });

      if (hasGSAP) {
        lenisTickerCb = (time) => {
          if (lenisInstance) lenisInstance.raf(time * 1000);
        };
        window.gsap.ticker.add(lenisTickerCb);
        window.gsap.ticker.lagSmoothing(500, 33);
      } else {
        const raf = (time) => {
          if (!lenisInstance) {
            lenisRafId = null;
            return;
          }
          lenisInstance.raf(time);
          lenisRafId = requestAnimationFrame(raf);
        };
        lenisRafId = requestAnimationFrame(raf);
      }
    }

    initLenisFn = initLenis;
    destroyLenisFn = destroyLenis;
    initLenis();

    if (hasGSAP && hasScrollTrigger && !reducedMotion) {
      const g = window.gsap;

      // Hero Scroll Scrub (disabled in lite tier to keep mobile & weak PCs locked at 60fps)
      if (perfTier === 'high') {
        heroScrubTweens.push(
          g.to('#hero-photo-img', {
            yPercent: -6,
            ease: 'none',
            scrollTrigger: {
              trigger: '#hero',
              start: 'top top',
              end: 'bottom top',
              scrub: true,
            },
          })
        );

        heroScrubTweens.push(
          g.fromTo(
            '#hero-watermark',
            { opacity: 0, scale: 0.92 },
            {
              opacity: 1,
              scale: 1.06,
              ease: 'none',
              scrollTrigger: {
                trigger: '#hero',
                start: 'top top',
                end: 'bottom top',
                scrub: true,
              },
            }
          )
        );
      }

      // Masked Section Headings
      document.querySelectorAll('.js-line-reveal').forEach((heading) => {
        g.from(heading, {
          yPercent: 108,
          duration: 0.7,
          ease: 'power3.out',
          clearProps: 'transform',
          scrollTrigger: {
            trigger: heading,
            start: 'top 90%',
            once: true,
          },
        });
      });

      // Horizontal Hairlines Draw Left-to-Right
      document.querySelectorAll('.js-draw-line').forEach((line) => {
        g.fromTo(
          line,
          { scaleX: 0 },
          {
            scaleX: 1,
            duration: 0.85,
            ease: 'power3.out',
            scrollTrigger: {
              trigger: line,
              start: 'top 92%',
              once: true,
            },
          }
        );
      });

      // Vertical Hairlines Draw Top-to-Bottom (Stories #02-#03)
      document.querySelectorAll('.js-draw-vline').forEach((vline) => {
        g.fromTo(
          vline,
          { scaleY: 0 },
          {
            scaleY: 1,
            duration: 0.75,
            ease: 'power3.out',
            scrollTrigger: {
              trigger: vline,
              start: 'top 90%',
              once: true,
            },
          }
        );
      });

      // Lead Story Photo Curtain Reveal
      const leadPhoto = document.querySelector('.js-lead-photo-reveal');
      if (leadPhoto) {
        g.fromTo(
          leadPhoto,
          { clipPath: 'inset(14% 0% 0% 0%)' },
          {
            clipPath: 'inset(0% 0% 0% 0%)',
            duration: 0.85,
            ease: 'expo.out',
            scrollTrigger: {
              trigger: leadPhoto,
              start: 'top 88%',
              once: true,
            },
          }
        );
      }

      // Story Table Rows Staggered Entrance
      const storyRows = document.querySelectorAll('.js-story-row');
      if (storyRows.length) {
        g.from(storyRows, {
          y: 26,
          opacity: 0,
          duration: 0.65,
          stagger: 0.12,
          ease: 'power3.out',
          clearProps: 'transform,opacity',
          scrollTrigger: {
            trigger: '#stories-table-slot',
            start: 'top 88%',
            once: true,
          },
        });
      }

      // Bauhaus 2x3 Topics Grid Stagger
      const topicCells = document.querySelectorAll('#topics-grid .topic-cell');
      if (topicCells.length) {
        g.from(topicCells, {
          y: 28,
          opacity: 0,
          scale: 0.97,
          duration: 0.6,
          stagger: 0.075,
          ease: 'power3.out',
          clearProps: 'transform,opacity',
          scrollTrigger: {
            trigger: '#topics-grid',
            start: 'top 86%',
            once: true,
          },
        });
      }

      // Archive Cards Staggered Slide-In
      const archiveCards = document.querySelectorAll('#archive-track .archive-card');
      if (archiveCards.length) {
        g.from(archiveCards, {
          x: 48,
          opacity: 0,
          duration: 0.72,
          stagger: 0.1,
          ease: 'power3.out',
          clearProps: 'transform,opacity',
          scrollTrigger: {
            trigger: '#archive-track',
            start: 'top 88%',
            once: true,
          },
        });
      }

      // Footer 6-Column Directory Stagger
      const footerCols = document.querySelectorAll('.js-footer-col');
      if (footerCols.length) {
        g.from(footerCols, {
          y: 20,
          opacity: 0,
          duration: 0.55,
          stagger: 0.06,
          ease: 'power2.out',
          clearProps: 'transform,opacity',
          scrollTrigger: {
            trigger: '#footer-grid',
            start: 'top 90%',
            once: true,
          },
        });
      }
    }

    // Smooth Anchor Navigation
    document.querySelectorAll('a[href^="#"]').forEach((anchor) => {
      anchor.addEventListener('click', (e) => {
        const id = anchor.getAttribute('href');
        if (!id || id === '#') return;
        const target = document.querySelector(id);
        if (!target) return;
        e.preventDefault();
        if (lenisInstance && !reducedMotion) {
          lenisInstance.scrollTo(target, { offset: 0 });
        } else {
          target.scrollIntoView({ behavior: reducedMotion ? 'auto' : 'smooth' });
        }
      });
    });
  }

  /* ------------------------------------------------------------------------
     4. 3D Helical / Spiral Drum Carousel (ScrollTrigger + Observer + Depth)
     ------------------------------------------------------------------------ */
  function setupSpiralCarousel() {
    const stage = document.getElementById('spiral-stage');
    const drum = document.getElementById('spiral-drum');
    const prevBtn = document.getElementById('spiral-prev');
    const nextBtn = document.getElementById('spiral-next');
    if (!stage || !drum) return;

    const COLS = 8;
    const ROWS = 3;
    const cards = Array.from(drum.querySelectorAll('.spiral-card'));

    let targetRotY = -12;
    let currentRotY = -12;
    let velocity = 0;
    let isDragging = false;
    let dragDistance = 0;
    let suppressClickUntil = 0;
    let isDesktop3D = false;

    function layoutSpiral() {
      const vw = window.innerWidth;
      isDesktop3D = vw >= 768 && perfTier === 'high' && !reducedMotion;
      stage.classList.toggle('is-3d-active', isDesktop3D);

      if (!isDesktop3D) {
        cards.forEach((card) => {
          card.style.width = '';
          card.style.height = '';
          card.style.marginLeft = '';
          card.style.marginTop = '';
          card.style.transform = '';
          card.style.opacity = '';
          card.style.filter = '';
        });
        drum.style.transform = '';
        return;
      }

      const cardW = Math.round(Math.min(240, Math.max(174, vw * 0.132)));
      const cardH = Math.round(cardW * 0.82);
      const gap = Math.round(Math.max(16, vw * 0.015));
      const radius = ((cardW + gap) / 2) / Math.tan(Math.PI / COLS);
      const helicalPitch = Math.round(cardH * 0.28);

      cards.forEach((card, idx) => {
        const col = idx % COLS;
        const row = Math.floor(idx / COLS);
        const angle = (360 / COLS) * col;
        const wrappedCol = col - COLS / 2;
        const yOffset = (row - (ROWS - 1) / 2) * (cardH + gap) + wrappedCol * (helicalPitch * 0.35);

        card.style.width = `${cardW}px`;
        card.style.height = `${cardH}px`;
        card.style.marginLeft = `${-cardW / 2}px`;
        card.style.marginTop = `${-cardH / 2}px`;
        card.style.transform = `rotateY(${angle}deg) translate3d(0, ${yOffset}px, ${radius}px)`;
      });
    }

    let isStageVisible = false;
    let rafId = null;
    const lastOps = new Array(cards.length).fill('');

    function startTick() {
      if (rafId === null && isDesktop3D && isStageVisible) {
        rafId = requestAnimationFrame(tick);
      }
    }

    function stopTick() {
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
    }

    const latestSection = document.getElementById('latest') || stage;
    if ('IntersectionObserver' in window) {
      const io = new IntersectionObserver(
        (entries) => {
          const entry = entries[0];
          isStageVisible = Boolean(entry && entry.isIntersecting);
          if (isStageVisible) startTick();
          else stopTick();
        },
        { rootMargin: '200px 0px' }
      );
      io.observe(latestSection);
    } else {
      isStageVisible = true;
    }

    layoutSpiral();
    window.addEventListener('resize', () => {
      layoutSpiral();
      if (isDesktop3D && isStageVisible) startTick();
      else if (!isDesktop3D) stopTick();
    });
    stage.addEventListener('dragstart', (e) => e.preventDefault());

    // Drag with GSAP Observer (smooth pointer + touch + inertia) or Pointer fallback
    if (hasGSAP && hasObserver) {
      window.Observer.create({
        target: stage,
        type: 'pointer,touch',
        dragMinimum: 2,
        lockAxis: true,
        onPress: () => {
          if (!isDesktop3D) return;
          isDragging = true;
          dragDistance = 0;
          stage.classList.add('is-dragging');
          startTick();
        },
        onDrag: (self) => {
          if (!isDesktop3D || !isDragging) return;
          const dx = self.deltaX || 0;
          dragDistance += Math.abs(dx);
          velocity = dx * 0.28;
          targetRotY += velocity;
          startTick();
        },
        onRelease: () => {
          if (!isDragging) return;
          isDragging = false;
          stage.classList.remove('is-dragging');
          if (dragDistance > 6) {
            suppressClickUntil = performance.now() + 140;
          }
        },
      });
    } else {
      let lastX = 0;
      stage.addEventListener('pointerdown', (e) => {
        if (!isDesktop3D) return;
        isDragging = true;
        lastX = e.clientX;
        dragDistance = 0;
        stage.classList.add('is-dragging');
        startTick();
      });
      window.addEventListener('pointermove', (e) => {
        if (!isDragging || !isDesktop3D) return;
        const dx = e.clientX - lastX;
        lastX = e.clientX;
        dragDistance += Math.abs(dx);
        velocity = dx * 0.28;
        targetRotY += velocity;
      });
      window.addEventListener('pointerup', () => {
        if (!isDragging) return;
        isDragging = false;
        stage.classList.remove('is-dragging');
        if (dragDistance > 6) suppressClickUntil = performance.now() + 140;
      });
    }

    // Scroll-to-Spin coupled smoothly to ScrollTrigger progress across #latest
    if (hasGSAP && hasScrollTrigger) {
      let prevProgress = 0;
      window.ScrollTrigger.create({
        trigger: '#latest',
        start: 'top bottom',
        end: 'bottom top',
        onEnter: (self) => { prevProgress = self.progress; },
        onEnterBack: (self) => { prevProgress = self.progress; },
        onUpdate: (self) => {
          const delta = self.progress - prevProgress;
          prevProgress = self.progress;
          if (!isDesktop3D || reducedMotion || isDragging) return;
          targetRotY -= delta * 240;
          startTick();
        },
      });
    }

    // Keyboard & button spin (falls back to smooth horizontal deck scroll in lite/2D mode)
    stage.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowLeft') {
        if (isDesktop3D) { targetRotY += 360 / COLS; startTick(); }
        else drum.scrollBy({ left: -300, behavior: 'smooth' });
      }
      if (e.key === 'ArrowRight') {
        if (isDesktop3D) { targetRotY -= 360 / COLS; startTick(); }
        else drum.scrollBy({ left: 300, behavior: 'smooth' });
      }
    });

    if (prevBtn) {
      prevBtn.addEventListener('click', () => {
        if (isDesktop3D) { targetRotY += 360 / COLS; startTick(); }
        else drum.scrollBy({ left: -300, behavior: 'smooth' });
      });
    }
    if (nextBtn) {
      nextBtn.addEventListener('click', () => {
        if (isDesktop3D) { targetRotY -= 360 / COLS; startTick(); }
        else drum.scrollBy({ left: 300, behavior: 'smooth' });
      });
    }

    // Card click opens modal (only if not dragged)
    cards.forEach((card) => {
      card.addEventListener('click', () => {
        if (dragDistance > 6 || performance.now() < suppressClickUntil) return;
        const item = DATA.spiralCards.find((c) => c.id === card.dataset.cardId);
        if (item) openSpiralCardModal(item);
      });
    });

    function tick() {
      if (!isDesktop3D || !isStageVisible || videoModalOpen) {
        rafId = null;
        return;
      }

      if (!isDragging) {
        targetRotY += velocity;
        velocity *= 0.92;
        if (!reducedMotion) {
          targetRotY += 0.035; // Subtle ambient idle rotation
        }
      }
      currentRotY += (targetRotY - currentRotY) * 0.12;
      drum.style.transform = `rotateY(${currentRotY.toFixed(3)}deg)`;

      // Cylindrical depth opacity without per-frame CSS filter thrashing
      for (let i = 0; i < cards.length; i++) {
        const card = cards[i];
        if (card.classList.contains('is-dimmed')) {
          if (lastOps[i] !== '') {
            lastOps[i] = '';
            card.style.opacity = '';
          }
          continue;
        }
        const col = i % COLS;
        const worldDeg = ((360 / COLS) * col + currentRotY) % 360;
        const rad = (worldDeg * Math.PI) / 180;
        const facing = Math.max(0, Math.cos(rad)); // 1 = front center, 0 = side edge
        const opStr = (0.68 + 0.32 * facing).toFixed(2);
        if (lastOps[i] !== opStr) {
          lastOps[i] = opStr;
          card.style.opacity = opStr;
        }
      }

      if (reducedMotion && !isDragging && Math.abs(velocity) < 0.01 && Math.abs(targetRotY - currentRotY) < 0.01) {
        rafId = null;
        return;
      }
      rafId = requestAnimationFrame(tick);
    }
    resumeSpiralAfterModal = () => {
      if (isDesktop3D && isStageVisible && !videoModalOpen) startTick();
    };
    refreshSpiralTier = () => {
      layoutSpiral();
      if (isDesktop3D && isStageVisible && !videoModalOpen) startTick();
      else stopTick();
    };
    if (isDesktop3D && isStageVisible) startTick();
  }

  /* ------------------------------------------------------------------------
     5. Topics Filter Integration
     ------------------------------------------------------------------------ */
  function setupTopicFilters() {
    const buttons = Array.from(document.querySelectorAll('[data-topic-filter]'));
    const pill = document.getElementById('spiral-filter-pill');
    const pillLabel = document.getElementById('spiral-filter-label');
    const clearBtn = document.getElementById('spiral-filter-clear');
    const resetBtn = document.getElementById('spiral-reset-btn');
    const countLabel = document.getElementById('spiral-count-label');

    let activeTopic = null;

    function applyFilter(topicKey, shouldScroll = false) {
      activeTopic = activeTopic === topicKey ? null : topicKey;

      buttons.forEach((btn) => {
        const isOn = btn.dataset.topicFilter === activeTopic;
        btn.classList.toggle('is-active', isOn);
        btn.setAttribute('aria-pressed', String(isOn));
      });

      const cards = Array.from(document.querySelectorAll('#spiral-drum .spiral-card'));
      let matched = 0;
      cards.forEach((card) => {
        const show = !activeTopic || card.dataset.topic === activeTopic;
        card.classList.toggle('is-dimmed', !show);
        if (show) matched++;
      });

      if (pill && pillLabel) {
        if (activeTopic) {
          pill.classList.remove('hidden');
          pill.classList.add('inline-flex');
          pillLabel.textContent = `LĨNH VỰC: ${activeTopic.toUpperCase()}`;
        } else {
          pill.classList.add('hidden');
          pill.classList.remove('inline-flex');
        }
      }

      if (countLabel) {
        countLabel.textContent = activeTopic
          ? `${matched} THẺ PHÙ HỢP · ${activeTopic.toUpperCase()}`
          : '24 DỰ ÁN & KỸ NĂNG · CẬP NHẬT 2026';
      }

      if (shouldScroll && activeTopic) {
        const latest = document.getElementById('latest');
        if (latest) {
          if (lenisInstance && !reducedMotion) lenisInstance.scrollTo(latest);
          else latest.scrollIntoView({ behavior: reducedMotion ? 'auto' : 'smooth' });
        }
      }
    }

    buttons.forEach((btn) => {
      btn.addEventListener('click', () => applyFilter(btn.dataset.topicFilter, true));
    });

    if (clearBtn) clearBtn.addEventListener('click', () => applyFilter(activeTopic, false));
    if (resetBtn) {
      resetBtn.addEventListener('click', () => {
        activeTopic = null;
        applyFilter(null, false);
        const latest = document.getElementById('latest');
        if (latest) {
          if (lenisInstance && !reducedMotion) lenisInstance.scrollTo(latest);
          else latest.scrollIntoView({ behavior: reducedMotion ? 'auto' : 'smooth' });
        }
      });
    }
  }

  /* ------------------------------------------------------------------------
     6. Past Issues Inertial Drag + GSAP quickTo Dual-State Magnetic Cursor
     ------------------------------------------------------------------------ */
  function setupArchiveInteractions() {
    const wrap = document.getElementById('archive-track-wrap');
    const track = document.getElementById('archive-track');
    const cursor = document.getElementById('floating-cursor');
    if (!wrap || !track) return;

    let isDown = false;
    let startX = 0;
    let lastX = 0;
    let targetScroll = track.scrollLeft;
    let currentScroll = track.scrollLeft;
    let maxScroll = 0;
    let scrollVel = 0;
    let moved = 0;
    let suppressCardClickUntil = 0;
    let archiveRafId = null;

    function ensureArchiveLoop() {
      if (archiveRafId === null) {
        archiveRafId = requestAnimationFrame(animateArchiveScroll);
      }
    }

    track.addEventListener('dragstart', (e) => e.preventDefault());

    track.addEventListener('pointerdown', (e) => {
      if (e.pointerType !== 'mouse') return; // Preserve native touch momentum on mobile/tablet
      isDown = true;
      startX = e.clientX;
      lastX = e.clientX;
      targetScroll = track.scrollLeft;
      currentScroll = track.scrollLeft;
      maxScroll = Math.max(0, track.scrollWidth - track.clientWidth);
      scrollVel = 0;
      moved = 0;
      track.classList.add('is-dragging');
      if (cursor) cursor.classList.add('is-pressed');
      ensureArchiveLoop();
    });

    window.addEventListener('pointermove', (e) => {
      if (!isDown) return;
      const dx = e.clientX - lastX;
      lastX = e.clientX;
      moved = Math.max(moved, Math.abs(e.clientX - startX));
      scrollVel = -dx;
      targetScroll = Math.max(0, Math.min(maxScroll, targetScroll - dx));
    });

    window.addEventListener('pointerup', () => {
      if (!isDown) return;
      isDown = false;
      track.classList.remove('is-dragging');
      if (cursor) cursor.classList.remove('is-pressed');
      if (moved > 8) suppressCardClickUntil = performance.now() + 140;
    });

    function animateArchiveScroll() {
      if (isDown) {
        currentScroll += (targetScroll - currentScroll) * 0.35;
        track.scrollLeft = currentScroll;
      } else if (Math.abs(scrollVel) > 0.25) {
        targetScroll = Math.max(0, Math.min(maxScroll, targetScroll + scrollVel));
        scrollVel *= 0.92;
        currentScroll += (targetScroll - currentScroll) * 0.25;
        track.scrollLeft = currentScroll;
      } else {
        if (track.style.transform) track.style.transform = '';
        archiveRafId = null;
        return;
      }

      // Subtle kinetic skew during fast horizontal drag
      if (!reducedMotion && (isDown || Math.abs(scrollVel) > 1.2)) {
        const skew = Math.max(-1.2, Math.min(1.2, scrollVel * -0.04));
        track.style.transform = `skewX(${skew.toFixed(2)}deg)`;
      } else if (track.style.transform) {
        track.style.transform = '';
      }

      archiveRafId = requestAnimationFrame(animateArchiveScroll);
    }

    track.querySelectorAll('.archive-card').forEach((card) => {
      card.addEventListener('click', () => {
        if (moved > 8 || performance.now() < suppressCardClickUntil) return;
        const issue = DATA.pastIssues.find((i) => i.number === card.dataset.issueNumber);
        if (issue) openIssueModal(issue);
      });
    });

    // Dual-State Magnetic Cursor with GSAP quickTo (desktop fine pointers)
    const isFinePointer = window.matchMedia('(pointer: fine)').matches;
    if (!isFinePointer || !cursor) return;

    const moveX = hasGSAP ? window.gsap.quickTo(cursor, 'x', { duration: 0.22, ease: 'power3.out' }) : null;
    const moveY = hasGSAP ? window.gsap.quickTo(cursor, 'y', { duration: 0.22, ease: 'power3.out' }) : null;

    wrap.addEventListener('pointerenter', () => {
      if (perfTier !== 'high' || reducedMotion) return;
      cursor.style.opacity = '1';
    });

    wrap.addEventListener('pointerleave', () => {
      cursor.style.opacity = '0';
      cursor.classList.remove('is-pressed');
    });

    wrap.addEventListener('pointermove', (e) => {
      if (perfTier !== 'high' || reducedMotion) {
        if (cursor.style.opacity !== '0') cursor.style.opacity = '0';
        return;
      }
      if (moveX && moveY) {
        moveX(e.clientX);
        moveY(e.clientY);
      } else {
        cursor.style.left = `${e.clientX}px`;
        cursor.style.top = `${e.clientY}px`;
      }

      const onCard = Boolean(e.target.closest('.archive-card'));
      if (onCard) {
        cursor.textContent = 'XEM →';
        cursor.classList.remove('is-drag-mode');
      } else {
        cursor.textContent = 'KÉO ↔';
        cursor.classList.add('is-drag-mode');
      }
    });
  }

  /* ------------------------------------------------------------------------
     7. Footer Interactive Strip (Drag-to-Scroll + Preview)
     ------------------------------------------------------------------------ */
  function setupFooterStrip() {
    const strip = document.getElementById('footer-strip');
    if (!strip) return;

    let isDown = false;
    let startX = 0;
    let startScroll = 0;
    let moved = 0;

    strip.addEventListener('dragstart', (e) => e.preventDefault());
    strip.addEventListener('pointerdown', (e) => {
      if (e.pointerType !== 'mouse') return; // Preserve native touch swipe
      isDown = true;
      startX = e.clientX;
      startScroll = strip.scrollLeft;
      moved = 0;
      strip.classList.add('is-dragging');
    });
    window.addEventListener('pointermove', (e) => {
      if (!isDown) return;
      const dx = e.clientX - startX;
      moved = Math.max(moved, Math.abs(dx));
      strip.scrollLeft = startScroll - dx;
    });
    window.addEventListener('pointerup', () => {
      if (!isDown) return;
      isDown = false;
      strip.classList.remove('is-dragging');
    });

    strip.querySelectorAll('[data-strip-idx]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (moved > 6) return;
        const tile = DATA.footerTiles[Number(btn.dataset.stripIdx)];
        if (!tile || tile.type !== 'photo') return;
        openModal(
          'PORTFOLIO 2026 · THƯ VIỆN ẢNH',
          `<img src="${escapeHtml(tile.image)}" alt="${escapeHtml(tile.alt)}" class="story-media-img w-full max-h-[68vh] object-cover rounded-lg mb-4" />
           <p class="font-mono-tech text-xs uppercase text-[var(--ink-muted)]">${escapeHtml(tile.alt)}</p>`
        );
      });
    });
  }

  /* ------------------------------------------------------------------------
     8. Editorial Reader Modal, Archive Modal, Mobile Drawer, Motion Toggle & Form
     ------------------------------------------------------------------------ */
  const modal = document.getElementById('reader-modal');
  const modalEyebrow = document.getElementById('modal-eyebrow');
  const modalBody = document.getElementById('modal-body');
  const modalClose = document.getElementById('modal-close');

  function openModal(eyebrow, html) {
    if (!modal || !modalEyebrow || !modalBody) return;
    modalEyebrow.textContent = eyebrow;
    modalBody.innerHTML = html;
    modal.classList.add('is-open');
    document.body.style.overflow = 'hidden';
    if (lenisInstance) lenisInstance.stop();
    if (modalClose) modalClose.focus();
  }

  function closeModal() {
    if (!modal) return;
    modal.classList.remove('is-open');
    document.body.style.overflow = '';
    if (lenisInstance && !reducedMotion) lenisInstance.start();
  }

  function renderProjectLinks(item) {
    const links = [];
    if (item.demoUrl) {
      links.push(
        `<a href="${escapeHtml(item.demoUrl)}" target="_blank" rel="noopener noreferrer"
            class="inline-flex items-center gap-1.5 bg-[var(--theme-dark)] text-[var(--theme-dark-on)] px-4 py-2 rounded-full font-mono-tech text-[11px] tracking-[0.08em] uppercase hover:bg-[var(--theme-primary)] transition-colors">
           <span>XEM DEMO LIVE</span><span aria-hidden="true">↗</span>
         </a>`
      );
    }
    if (item.repoUrl) {
      links.push(
        `<a href="${escapeHtml(item.repoUrl)}" target="_blank" rel="noopener noreferrer"
            class="inline-flex items-center gap-1.5 border border-[var(--ink-primary)] text-[var(--ink-primary)] px-4 py-2 rounded-full font-mono-tech text-[11px] tracking-[0.08em] uppercase hover:bg-[var(--theme-dark)] hover:text-[var(--theme-dark-on)] transition-colors">
           <span>MÃ NGUỒN GITHUB</span><span aria-hidden="true">↗</span>
         </a>`
      );
    }
    return links.length ? `<div class="mt-6 flex flex-wrap gap-3">${links.join('')}</div>` : '';
  }

  function openStoryModal(story) {
    const paragraphs = story.fullText
      .map((p) => `<p class="text-base lg:text-lg leading-relaxed text-[var(--ink-body)] mb-4">${escapeHtml(p)}</p>`)
      .join('');

    openModal(
      `DỰ ÁN ${story.index} · ${story.topic.toUpperCase()} · ${story.readTime}`,
      `
      <h2 id="modal-title" class="text-[clamp(1.375rem,2.8vw,2.75rem)] font-normal tracking-[-0.03em] leading-tight mb-4">${escapeHtml(story.title)}</h2>
      <p class="font-mono-tech text-xs text-[var(--ink-muted)] mb-6">${escapeHtml(story.credits)}</p>
      <img src="${escapeHtml(story.image)}" alt="${escapeHtml(story.imageAlt)}" class="story-media-img w-full aspect-video object-cover rounded-lg mb-6" />
      <p class="text-lg lg:text-xl font-medium leading-snug mb-6 border-l-2 border-[var(--theme-primary)] pl-4">${escapeHtml(story.excerpt)}</p>
      ${paragraphs}
      ${renderProjectLinks(story)}
      `
    );
  }

  function openWorkModal(work) {
    const list = (work.highlights || [])
      .map(
        (h, i) =>
          `<li class="py-3 border-b border-[var(--border-subtle)] flex justify-between"><span class="font-mono-tech text-xs text-[var(--ink-muted)]">0${i + 1}</span><span class="flex-1 ml-6">${escapeHtml(h)}</span></li>`
      )
      .join('');
    openModal(
      `KINH NGHIỆM ${work.index} · ${work.period}`,
      `
      <div class="flex flex-wrap items-center gap-3 mb-3">
        <span class="px-2.5 py-0.5 rounded-[3px] font-mono-tech text-[11px] uppercase bg-[var(--theme-dark)] text-[var(--theme-dark-on)]">${escapeHtml(work.domain)}</span>
        <span class="font-mono-tech text-xs uppercase text-[var(--theme-primary-aa)]">${escapeHtml(work.periodFull)}</span>
      </div>
      <h2 id="modal-title" class="text-[clamp(1.375rem,2.8vw,2.75rem)] font-normal tracking-[-0.03em] leading-tight mb-2">${escapeHtml(work.company)}</h2>
      <p class="font-mono-tech text-xs text-[var(--ink-muted)] mb-6">${escapeHtml(work.role)}</p>
      <img src="${escapeHtml(work.image)}" alt="${escapeHtml(work.company)}" class="story-media-img w-full aspect-video object-cover rounded-lg mb-6" />
      <p class="text-base lg:text-lg leading-relaxed text-[var(--ink-body)] mb-5">${escapeHtml(work.summary)}</p>
      <p class="font-mono-tech text-[11px] tracking-[0.08em] uppercase text-[var(--ink-muted)] mb-2">TRÁCH NHIỆM &amp; DỰ ÁN TIÊU BIỂU</p>
      <ul>${list}</ul>
      ${renderProjectLinks(work)}
      `
    );
  }

  function openSpiralCardModal(item) {
    openModal(
      `${item.topic.toUpperCase()} · ${item.readTime}`,
      `
      <h2 id="modal-title" class="text-[clamp(1.375rem,2.8vw,2.75rem)] font-normal tracking-[-0.03em] leading-tight mb-4">${escapeHtml(item.title)}</h2>
      <img src="${escapeHtml(item.image)}" alt="${escapeHtml(item.title)}" class="story-media-img w-full max-h-[360px] object-cover rounded-lg mb-6" />
      <p class="text-lg leading-relaxed text-[var(--ink-body)] mb-4">${escapeHtml(item.excerpt)}</p>
      <p class="font-mono-tech text-xs tracking-[0.06em] uppercase text-[var(--ink-muted)]">Nguyễn Đình Tuân (@tunawebdev) · github.com/tuanndph33203</p>
      ${renderProjectLinks(item)}
      `
    );
  }

  function openIssueModal(issue) {
    const list = issue.highlights
      .map((h, i) => `<li class="py-3 border-b border-[var(--border-subtle)] flex justify-between"><span class="font-mono-tech text-xs text-[var(--ink-muted)]">0${i + 1}</span><span class="flex-1 ml-6">${escapeHtml(h)}</span></li>`)
      .join('');
    const roleLine = issue.role
      ? `<p class="font-mono-tech text-[11px] uppercase text-[var(--theme-primary-aa)] mb-3">${escapeHtml(issue.role)}</p>`
      : '';
    openModal(
      `KINH NGHIỆM · ${issue.number} · ${issue.date}`,
      `
      <div class="grid grid-cols-1 md:grid-cols-2 gap-6 items-start">
        <img src="${escapeHtml(issue.image)}" alt="${escapeHtml(issue.title)}" class="story-media-img w-full aspect-[3/4] object-cover rounded-lg" />
        <div>
          <h2 id="modal-title" class="text-[clamp(1.375rem,2.8vw,2.75rem)] font-normal tracking-[-0.03em] mb-2">${escapeHtml(issue.title)}</h2>
          ${roleLine}
          <p class="text-base leading-relaxed text-[var(--ink-body)] mb-5">${escapeHtml(issue.summary)}</p>
          <p class="font-mono-tech text-[11px] tracking-[0.08em] uppercase text-[var(--ink-muted)] mb-2">TRÁCH NHIỆM CHÍNH</p>
          <ul>${list}</ul>
          ${renderProjectLinks(issue)}
        </div>
      </div>
      `
    );
  }

  function setupModalsAndForms() {
    document.addEventListener('click', (e) => {
      const workBtn = e.target.closest('[data-work-id]');
      if (workBtn && Array.isArray(DATA.workHistory)) {
        const w = DATA.workHistory.find((item) => item.id === workBtn.dataset.workId);
        if (w) openWorkModal(w);
        return;
      }
      const storyBtn = e.target.closest('[data-story-id]');
      if (storyBtn) {
        const s = DATA.stories.find((item) => item.id === storyBtn.dataset.storyId);
        if (s) openStoryModal(s);
      }
    });

    if (modalClose) modalClose.addEventListener('click', closeModal);
    if (modal) {
      modal.addEventListener('click', (e) => {
        if (e.target === modal) closeModal();
      });
    }
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && modal && modal.classList.contains('is-open')) {
        closeModal();
      }
    });

    const allIssuesBtn = document.getElementById('archive-all-btn');
    if (allIssuesBtn) {
      allIssuesBtn.addEventListener('click', () => {
        const rows = DATA.pastIssues
          .map(
            (i) => `
          <div class="py-3 border-b border-[var(--border-subtle)] flex items-center justify-between gap-4">
            <span class="font-mono-tech text-xs">${escapeHtml(i.number)}</span>
            <span class="flex-1 font-medium">${escapeHtml(i.title)}</span>
            <span class="font-mono-tech text-[11px] text-[var(--ink-muted)]">${escapeHtml(i.date)}</span>
          </div>`
          )
          .join('');
        openModal(
          'TÓM TẮT CV 2026 · NGUYỄN ĐÌNH TUÂN',
          `<h2 id="modal-title" class="text-[clamp(1.375rem,2.8vw,2.75rem)] mb-2">Dự Án &amp; Hành Trình Phát Triển (2024 – 2026)</h2>
           <p class="font-mono-tech text-xs text-[var(--ink-muted)] mb-5">3+ năm làm Web &amp; Phần mềm tự động · ĐH GTVT UTC (GPA 3.51/4.0) · 750 TOEIC</p>
           ${rows}
           <div class="mt-6 flex flex-wrap gap-3">
             <a href="https://www.topcv.vn/xem-cv/UA1XAAFTUQQHA1VSVlUGU1JTCAgDCgEHDFVTUQ0fbf" target="_blank" rel="noopener noreferrer"
                class="inline-flex items-center gap-2 bg-[var(--theme-dark)] text-[var(--theme-dark-on)] px-4 py-2 rounded-full font-mono-tech text-xs uppercase hover:bg-[var(--theme-primary)] transition-colors">
               <span>XEM CV ĐẦY ĐỦ TRÊN TOPCV</span><span aria-hidden="true">↗</span>
             </a>
             <a href="https://yt-trend-one.vercel.app" target="_blank" rel="noopener noreferrer"
                class="inline-flex items-center gap-2 border border-[var(--ink-primary)] px-4 py-2 rounded-full font-mono-tech text-xs uppercase hover:bg-[var(--theme-dark)] hover:text-[var(--theme-dark-on)] transition-colors">
               <span>YT-TREND AI LIVE</span><span aria-hidden="true">↗</span>
             </a>
             <a href="https://github.com/tuanndph33203?tab=repositories" target="_blank" rel="noopener noreferrer"
                class="inline-flex items-center gap-2 border border-[var(--ink-primary)] px-4 py-2 rounded-full font-mono-tech text-xs uppercase hover:bg-[var(--theme-dark)] hover:text-[var(--theme-dark-on)] transition-colors">
               <span>27 REPOS GITHUB</span><span aria-hidden="true">↗</span>
             </a>
             <a href="mailto:nguyendinhtuan22824@gmail.com"
                class="inline-flex items-center gap-2 border border-[var(--ink-primary)] px-4 py-2 rounded-full font-mono-tech text-xs uppercase hover:bg-[var(--theme-dark)] hover:text-[var(--theme-dark-on)] transition-colors">
               <span>GỬI EMAIL</span>
             </a>
           </div>`
        );
      });
    }

    const privacyBtn = document.getElementById('privacy-btn');
    if (privacyBtn) {
      privacyBtn.addEventListener('click', () => {
        openModal(
          'HỒ SƠ CÁ NHÂN · NGUYỄN ĐÌNH TUÂN',
          `<h2 id="modal-title" class="text-[clamp(1.375rem,2.8vw,2.75rem)] mb-3">Phát triển Website &amp; Giải pháp Tự động hóa</h2>
           <p class="font-mono-tech text-xs uppercase text-[var(--theme-primary-aa)] mb-5">CẦU GIẤY, HÀ NỘI · 0369 966 301 · NGUYENDINHTUAN22824@GMAIL.COM</p>
           <div class="space-y-3 text-sm leading-relaxed text-[var(--ink-body)] mb-6">
             <p><strong>Giới thiệu ngắn:</strong> Hơn 3 năm kinh nghiệm thiết kế giao diện Website chuyên nghiệp và phát triển các phần mềm tự động hóa giúp doanh nghiệp tiết kiệm thời gian vận hành (ZaloCRM, CapCutAPI Studio, Trợ lý AI).</p>
             <p><strong>Quá trình công tác:</strong> <code>2026</code>: <strong>ANSOLUTION JSC</strong> · <code>2025</code>: <strong>Viettel Cyber Security</strong> · <code>2024</code>: <strong>SmartOSC JSC</strong>.</p>
             <p><strong>Học vấn &amp; Chứng chỉ:</strong> Tốt nghiệp Đại học Giao thông Vận tải (UTC) — Lập trình Web (<strong>GPA 3.51/4.0</strong>) · Chứng chỉ Quốc tế Udemy 2025 về Kiến trúc &amp; Bảo mật Web.</p>
             <p><strong>Ngoại ngữ:</strong> Tiếng Anh <strong>750 TOEIC</strong> (đọc hiểu tài liệu &amp; giao tiếp công việc tốt) · Tiếng Trung (giao tiếp cơ bản).</p>
             <p><strong>Sản phẩm &amp; Dịch vụ thế mạnh:</strong> Thiết kế Website doanh nghiệp/bán hàng tối ưu Google (SEO); Phần mềm quản lý &amp; CSKH đa tài khoản Zalo (ZaloCRM); Hệ thống làm video, lồng tiếng &amp; phụ đề AI hàng loạt (CapCutAPI); Xây dựng công cụ tự động theo yêu cầu.</p>
             <p class="text-xs text-[var(--ink-muted)]"><strong>Công nghệ sử dụng (dành cho bộ phận kỹ thuật):</strong> Angular, Vue 3, React, TypeScript, Node.js (Fastify/NestJS), Python (Flask, Whisper, OCR), PostgreSQL, Redis, Docker.</p>
           </div>
           <div class="flex flex-wrap gap-3">
             <a href="mailto:nguyendinhtuan22824@gmail.com" class="px-4 py-2 rounded-full bg-[var(--theme-dark)] text-[var(--theme-dark-on)] font-mono-tech text-[11px] uppercase hover:bg-[var(--theme-primary)] transition-colors">GỬI EMAIL</a>
             <a href="tel:0369966301" class="px-4 py-2 rounded-full border border-[var(--ink-primary)] font-mono-tech text-[11px] uppercase hover:bg-[var(--theme-dark)] hover:text-[var(--theme-dark-on)] transition-colors">GỌI 0369 966 301</a>
             <a href="https://www.topcv.vn/xem-cv/UA1XAAFTUQQHA1VSVlUGU1JTCAgDCgEHDFVTUQ0fbf" target="_blank" rel="noopener noreferrer" class="px-4 py-2 rounded-full border border-[var(--ink-primary)] font-mono-tech text-[11px] uppercase hover:bg-[var(--theme-dark)] hover:text-[var(--theme-dark-on)] transition-colors">XEM CV TOPCV ↗</a>
             <a href="https://github.com/tuanndph33203/CapCutAPI" target="_blank" rel="noopener noreferrer" class="px-4 py-2 rounded-full border border-[var(--ink-primary)] font-mono-tech text-[11px] uppercase hover:bg-[var(--theme-dark)] hover:text-[var(--theme-dark-on)] transition-colors">CAPCUTAPI GITHUB ↗</a>
             <a href="https://github.com/tuanndph33203" target="_blank" rel="noopener noreferrer" class="px-4 py-2 rounded-full border border-[var(--ink-primary)] font-mono-tech text-[11px] uppercase hover:bg-[var(--theme-dark)] hover:text-[var(--theme-dark-on)] transition-colors">GITHUB ↗</a>
             <a href="https://www.youtube.com/@tunawebdev" target="_blank" rel="noopener noreferrer" class="px-4 py-2 rounded-full border border-[var(--ink-primary)] font-mono-tech text-[11px] uppercase hover:bg-[var(--theme-dark)] hover:text-[var(--theme-dark-on)] transition-colors">YOUTUBE @TUNAWEBDEV ↗</a>
             <a href="https://t.me/vizitodevbot" target="_blank" rel="noopener noreferrer" class="px-4 py-2 rounded-full border border-[var(--ink-primary)] font-mono-tech text-[11px] uppercase hover:bg-[var(--theme-dark)] hover:text-[var(--theme-dark-on)] transition-colors">TELEGRAM @VIZITODEVBOT ↗</a>
           </div>`
        );
      });
    }

    // Performance Mode Toggle Button in Footer (auto -> lite -> off -> high)
    const motionBtn = document.getElementById('motion-toggle-btn');
    if (motionBtn) {
      const MODE_CYCLE = ['auto', 'lite', 'off', 'high'];
      const syncMotionButton = () => {
        let label = 'HIỆU NĂNG: TỰ ĐỘNG';
        if (prefMode === 'auto') {
          label = perfTier === 'lite' ? 'HIỆU NĂNG: TỰ ĐỘNG (NHẸ)' : 'HIỆU NĂNG: TỰ ĐỘNG (CAO)';
        } else if (prefMode === 'high') {
          label = 'HIỆU NĂNG: CAO';
        } else if (prefMode === 'lite') {
          label = 'HIỆU NĂNG: NHẸ';
        } else {
          label = 'HIỆU ỨNG: TẮT';
        }
        motionBtn.textContent = label;
        motionBtn.setAttribute('aria-pressed', String(prefMode !== 'auto'));
      };
      syncMotionButtonFn = syncMotionButton;
      syncMotionButton();

      motionBtn.addEventListener('click', () => {
        const curIdx = MODE_CYCLE.indexOf(prefMode);
        const nextPref = MODE_CYCLE[(curIdx + 1) % MODE_CYCLE.length];
        const nextTier = nextPref === 'auto' ? hardwareTier : nextPref === 'high' ? 'high' : 'lite';
        applyRuntimePerformance(nextPref, nextTier, true);
      });
    }

    // Header Subscribe + jumps to form & focuses input
    const headerSubBtn = document.getElementById('header-subscribe-btn');
    const emailInput = document.getElementById('newsletter-email');
    if (headerSubBtn && emailInput) {
      headerSubBtn.addEventListener('click', () => {
        const target = document.getElementById('newsletter');
        if (target) {
          if (lenisInstance && !reducedMotion) lenisInstance.scrollTo(target);
          else target.scrollIntoView({ behavior: reducedMotion ? 'auto' : 'smooth' });
        }
        setTimeout(() => emailInput.focus(), 450);
      });
    }

    // Newsletter validation
    const form = document.getElementById('newsletter-form');
    const statusEl = document.getElementById('newsletter-status');
    if (form && emailInput && statusEl) {
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        const email = emailInput.value.trim();
        const valid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);

        if (!valid) {
          statusEl.textContent = 'VUI LÒNG NHẬP ĐỊA CHỈ EMAIL HỢP LỆ.';
          statusEl.style.color = 'var(--theme-primary-aa)';
          emailInput.focus();
          return;
        }

        statusEl.textContent = 'ĐANG GỬI THÔNG TIN...';
        statusEl.style.color = 'var(--ink-muted)';

        setTimeout(() => {
          statusEl.textContent = '✓ ĐÃ NHẬN EMAIL — NGUYỄN ĐÌNH TUÂN (@TUNAWEBDEV) SẼ PHẢN HỒI SỚM NHẤT.';
          statusEl.style.color = 'var(--ink-primary)';
          emailInput.value = '';
        }, 320);
      });
    }

    // Mobile drawer
    const drawer = document.getElementById('mobile-drawer');
    const openBtn = document.getElementById('mobile-menu-open');
    const closeBtn = document.getElementById('mobile-menu-close');

    function setDrawer(open) {
      if (!drawer || !openBtn) return;
      drawer.classList.toggle('is-open', open);
      drawer.setAttribute('aria-hidden', String(!open));
      openBtn.setAttribute('aria-expanded', String(open));
      document.body.style.overflow = open ? 'hidden' : '';
      if (lenisInstance) {
        if (open) lenisInstance.stop();
        else if (!reducedMotion) lenisInstance.start();
      }
    }

    if (openBtn) openBtn.addEventListener('click', () => setDrawer(true));
    if (closeBtn) closeBtn.addEventListener('click', () => setDrawer(false));
    document.querySelectorAll('.mobile-nav-link').forEach((link) => {
      link.addEventListener('click', () => setDrawer(false));
    });
  }

  function setupThemeSwitcher() {
    const THEME_ORDER = ['cobalt', 'executive', 'editorial'];
    const THEME_LABELS = {
      cobalt: 'TÔNG: XANH',
      executive: 'TÔNG: DOANH NHÂN',
      editorial: 'TÔNG: TẠP CHÍ',
    };
    const rootEl = document.documentElement;
    const cycleBtn = document.getElementById('theme-cycle-btn');

    function applyTheme(name) {
      const next = THEME_ORDER.includes(name) ? name : 'cobalt';
      rootEl.dataset.theme = next;
      try {
        localStorage.setItem('portfolio_theme', next);
      } catch (e) {}

      document.querySelectorAll('[data-theme-pick]').forEach((btn) => {
        const active = btn.dataset.themePick === next;
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-pressed', String(active));
      });

      if (cycleBtn) {
        cycleBtn.textContent = THEME_LABELS[next] || THEME_LABELS.cobalt;
      }
    }

    const saved = (() => {
      try {
        return localStorage.getItem('portfolio_theme');
      } catch (e) {
        return null;
      }
    })();
    applyTheme(saved || rootEl.dataset.theme || 'cobalt');

    document.querySelectorAll('[data-theme-pick]').forEach((btn) => {
      btn.addEventListener('click', () => {
        applyTheme(btn.dataset.themePick);
      });
    });

    if (cycleBtn) {
      cycleBtn.addEventListener('click', () => {
        const current = THEME_ORDER.includes(rootEl.dataset.theme) ? rootEl.dataset.theme : 'cobalt';
        const nextIdx = (THEME_ORDER.indexOf(current) + 1) % THEME_ORDER.length;
        applyTheme(THEME_ORDER[nextIdx]);
      });
    }
  }

  /* ------------------------------------------------------------------------
     8b. 47 Motdes-Style Video Gallery (+8 pagination, hover-play, cinema lightbox)
     ------------------------------------------------------------------------ */
  function setupWebDemosShowcase() {
    const demos = Array.isArray(window.PORTFOLIO_DEMOS) ? window.PORTFOLIO_DEMOS : [];
    const grid = document.getElementById('web-demos-grid');
    const filterBar = document.getElementById('demos-filter-bar');
    const searchInput = document.getElementById('demos-search-input');
    const countLabel = document.getElementById('demos-count-label');
    const loadMoreBtn = document.getElementById('demos-load-more-btn');
    const collapseBtn = document.getElementById('demos-collapse-btn');

    const modal = document.getElementById('demo-preview-modal');
    const idxEl = document.getElementById('demo-preview-index');
    const titleEl = document.getElementById('demo-preview-title');
    const catEl = document.getElementById('demo-preview-cat');
    const summaryEl = document.getElementById('demo-preview-summary');
    const prevBtn = document.getElementById('demo-preview-prev');
    const nextBtn = document.getElementById('demo-preview-next');
    const fullscreenBtn = document.getElementById('demo-preview-fullscreen');
    const inquireBtn = document.getElementById('demo-preview-inquire');
    const likeBtn = document.getElementById('demo-preview-like');
    const shareBtn = document.getElementById('demo-preview-share');
    const quoteBtn = document.getElementById('demo-preview-quote');
    const closeBtn = document.getElementById('demo-preview-close');
    const videoEl = document.getElementById('demo-preview-video');

    if (!grid || !demos.length) return;

    const LIKES_KEY = 'portfolio_demo_likes';
    const finePointer = !!(window.matchMedia && window.matchMedia('(hover: hover) and (pointer: fine)').matches);
    let activeCat = 'ALL';
    let searchQuery = '';
    let pageCount = 1;
    let currentDemo = null;
    let activeHoverVid = null;
    let hoverTimer = null;
    let hoveredSlug = null;
    let shareResetTimer = null;

    function getGridColumns() {
      const tpl = (window.getComputedStyle(grid).gridTemplateColumns || '').trim();
      if (tpl && tpl !== 'none') {
        const count = tpl.split(/\s+/).filter(Boolean).length;
        if (count >= 1) return count;
      }
      const w = window.innerWidth;
      if (w >= 1024) return 5;
      if (w >= 768) return 3;
      return 2;
    }

    function getPageSize() {
      return getGridColumns() * 2;
    }

    let lastCols = getGridColumns();

    function loadLikes() {
      try {
        const raw = localStorage.getItem(LIKES_KEY);
        const parsed = raw ? JSON.parse(raw) : [];
        return Array.isArray(parsed) ? parsed : [];
      } catch (e) {
        return [];
      }
    }

    let likedSlugs = loadLikes();

    function syncLikeButton(slug) {
      if (!likeBtn) return;
      const liked = likedSlugs.includes(slug);
      likeBtn.classList.toggle('is-liked', liked);
      likeBtn.setAttribute('aria-pressed', String(liked));
      likeBtn.textContent = liked ? '♥' : '♡';
    }

    function stopHoverVideo() {
      if (hoverTimer) {
        clearTimeout(hoverTimer);
        hoverTimer = null;
      }
      hoveredSlug = null;
      if (!activeHoverVid) return;
      try {
        activeHoverVid.pause();
        activeHoverVid.removeAttribute('src');
        activeHoverVid.load();
      } catch (e) {}
      if (activeHoverVid.parentNode) activeHoverVid.parentNode.removeChild(activeHoverVid);
      activeHoverVid = null;
    }

    function getFiltered() {
      const q = searchQuery.trim().toLowerCase();
      return demos.filter((d) => {
        if (activeCat !== 'ALL' && d.category !== activeCat) return false;
        if (!q) return true;
        const hay = `${d.index} ${d.slug} ${d.title} ${d.category} ${(d.tags || []).join(' ')}`.toLowerCase();
        return hay.includes(q);
      });
    }

    function renderGrid() {
      stopHoverVideo();
      const list = getFiltered();
      const pageSize = getPageSize();
      const shownCount = Math.min(list.length, pageCount * pageSize);
      const visible = list.slice(0, shownCount);

      if (!visible.length) {
        grid.innerHTML = `<div class="col-span-full py-12 text-center border border-dashed border-[var(--border-muted)] rounded-xl font-mono-tech text-xs uppercase tracking-[0.08em] text-[var(--ink-muted)]">Không tìm thấy mẫu giao diện phù hợp.</div>`;
      } else {
        grid.innerHTML = visible
          .map(
            (d) => `
          <article class="demo-card group" data-demo-slug="${escapeHtml(d.slug)}" tabindex="0" role="button" aria-label="Xem video demo #${escapeHtml(d.index)} ${escapeHtml(d.title)}">
            <div class="demo-card__thumb">
              <img src="${escapeHtml(d.thumb)}" alt="Xem trước ${escapeHtml(d.title)}" loading="lazy" decoding="async" />
              <span class="demo-play-pill" aria-hidden="true">▶</span>
              <span class="absolute top-2 left-2 z-10 px-1.5 py-0.5 rounded bg-black/75 text-white font-mono-tech text-[10px] tracking-[0.06em]">#${escapeHtml(d.index)}</span>
            </div>
            <div class="flex items-baseline justify-between gap-2 px-0.5">
              <h3 class="text-xs sm:text-sm font-medium leading-snug tracking-tight truncate group-hover:text-[var(--theme-primary-aa)] transition-colors">${escapeHtml(d.title)}</h3>
              <span class="hidden sm:inline font-mono-tech text-[9px] tracking-[0.05em] uppercase text-[var(--ink-muted)] shrink-0">${escapeHtml(d.category)}</span>
            </div>
          </article>`
          )
          .join('');
      }

      if (countLabel) {
        countLabel.textContent = `HIỂN THỊ ${shownCount} / ${list.length} MẪU`;
      }

      const remaining = Math.max(0, list.length - shownCount);
      if (loadMoreBtn) {
        if (remaining > 0) {
          loadMoreBtn.style.display = '';
          const step = Math.min(pageSize, remaining);
          const span = loadMoreBtn.querySelector('span');
          if (span) span.textContent = `Hiển thị thêm ${step} mẫu (còn ${remaining}) ↓`;
        } else {
          loadMoreBtn.style.display = 'none';
        }
      }

      if (collapseBtn) {
        collapseBtn.style.display = shownCount > pageSize ? 'inline-flex' : 'none';
        const cSpan = collapseBtn.querySelector('span');
        if (cSpan) cSpan.textContent = `Thu gọn về ${pageSize} mẫu ↑`;
      }
    }

    function openDemoPreview(slug) {
      stopHoverVideo();
      const demo = demos.find((x) => x.slug === slug);
      if (!demo || !modal || !videoEl) return;
      videoModalOpen = true;
      refreshMarqueesState();
      currentDemo = demo;
      if (idxEl) idxEl.textContent = `#${demo.index}`;
      if (titleEl) titleEl.textContent = demo.title;
      if (catEl) catEl.textContent = `Thiết kế Web · ${demo.category}`;
      if (summaryEl) summaryEl.textContent = demo.summary || '';
      syncLikeButton(demo.slug);
      videoEl.poster = demo.thumb;
      videoEl.src = demo.videoUrl;
      videoEl.currentTime = 0;
      const playPromise = videoEl.play();
      if (playPromise && typeof playPromise.catch === 'function') playPromise.catch(() => {});
      modal.classList.add('is-open');
      document.body.style.overflow = 'hidden';
      if (lenisInstance) lenisInstance.stop();
    }

    function stepModalVideo(dir) {
      const list = getFiltered();
      if (!list.length || !currentDemo) return;
      const curIdx = list.findIndex((x) => x.slug === currentDemo.slug);
      const nextIdx = curIdx === -1 ? 0 : (curIdx + dir + list.length) % list.length;
      openDemoPreview(list[nextIdx].slug);
    }

    function closeDemoPreview() {
      if (!modal) return;
      videoModalOpen = false;
      modal.classList.remove('is-open');
      if (videoEl) {
        videoEl.pause();
        videoEl.removeAttribute('src');
        videoEl.removeAttribute('poster');
        videoEl.load();
      }
      document.body.style.overflow = '';
      if (lenisInstance && !reducedMotion) lenisInstance.start();
      refreshMarqueesState();
      if (resumeSpiralAfterModal) resumeSpiralAfterModal();
    }

    if (videoEl) {
      videoEl.addEventListener('contextmenu', (e) => e.preventDefault());
    }

    if (finePointer) {
      grid.addEventListener('pointerover', (e) => {
        if (videoModalOpen || perfTier === 'lite' || reducedMotion) return;
        const card = e.target.closest('[data-demo-slug]');
        if (!card || !grid.contains(card)) return;
        const related = e.relatedTarget;
        if (related && card.contains(related)) return;
        const slug = card.getAttribute('data-demo-slug');
        const demo = demos.find((x) => x.slug === slug);
        const thumb = card.querySelector('.demo-card__thumb');
        if (!demo || !thumb) return;
        stopHoverVideo();
        hoveredSlug = slug;
        hoverTimer = setTimeout(() => {
          hoverTimer = null;
          if (videoModalOpen || hoveredSlug !== slug || !card.isConnected) return;
          const hv = document.createElement('video');
          hv.className = 'demo-card__hover-vid';
          hv.muted = true;
          hv.loop = true;
          hv.playsInline = true;
          hv.preload = 'auto';
          hv.setAttribute('aria-hidden', 'true');
          hv.src = demo.hoverVideoUrl || demo.videoUrl;
          const reveal = () => hv.classList.add('is-playing');
          hv.addEventListener('playing', reveal, { once: true });
          hv.addEventListener('loadeddata', reveal, { once: true });
          thumb.appendChild(hv);
          activeHoverVid = hv;
          const pp = hv.play();
          if (pp && typeof pp.catch === 'function') pp.catch(() => {});
        }, 150);
      });

      grid.addEventListener('pointerout', (e) => {
        const card = e.target.closest('[data-demo-slug]');
        if (!card) return;
        const related = e.relatedTarget;
        if (related && card.contains(related)) return;
        stopHoverVideo();
      });

      window.addEventListener('wheel', stopHoverVideo, { passive: true });
    }

    grid.addEventListener('click', (e) => {
      const card = e.target.closest('[data-demo-slug]');
      if (card) openDemoPreview(card.getAttribute('data-demo-slug'));
    });

    grid.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const card = e.target.closest('[data-demo-slug]');
      if (card) {
        e.preventDefault();
        openDemoPreview(card.getAttribute('data-demo-slug'));
      }
    });

    if (filterBar) {
      filterBar.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-demo-cat]');
        if (!btn) return;
        activeCat = btn.getAttribute('data-demo-cat') || 'ALL';
        pageCount = 1;
        filterBar.querySelectorAll('[data-demo-cat]').forEach((b) => {
          const active = b.getAttribute('data-demo-cat') === activeCat;
          b.classList.toggle('is-active', active);
          b.setAttribute('aria-pressed', String(active));
        });
        renderGrid();
        if (window.ScrollTrigger) window.ScrollTrigger.refresh();
      });
    }

    if (searchInput) {
      searchInput.addEventListener('input', () => {
        searchQuery = searchInput.value || '';
        pageCount = 1;
        renderGrid();
        if (window.ScrollTrigger) window.ScrollTrigger.refresh();
      });
    }

    if (loadMoreBtn) {
      loadMoreBtn.addEventListener('click', () => {
        pageCount += 1;
        renderGrid();
        if (window.ScrollTrigger) window.ScrollTrigger.refresh();
      });
    }

    if (collapseBtn) {
      collapseBtn.addEventListener('click', () => {
        pageCount = 1;
        renderGrid();
        if (window.ScrollTrigger) window.ScrollTrigger.refresh();
      });
    }

    window.addEventListener('resize', () => {
      const cols = getGridColumns();
      if (cols !== lastCols) {
        lastCols = cols;
        renderGrid();
        if (window.ScrollTrigger) window.ScrollTrigger.refresh();
      }
    });

    if (modal) {
      modal.addEventListener('click', (e) => {
        if (e.target === modal || !e.target.closest('.demo-stage-card, .demo-detail-panel')) {
          closeDemoPreview();
        }
      });
    }
    if (prevBtn) prevBtn.addEventListener('click', () => stepModalVideo(-1));
    if (nextBtn) nextBtn.addEventListener('click', () => stepModalVideo(1));
    if (closeBtn) closeBtn.addEventListener('click', closeDemoPreview);

    if (fullscreenBtn && videoEl) {
      fullscreenBtn.addEventListener('click', () => {
        try {
          if (videoEl.requestFullscreen) videoEl.requestFullscreen();
          else if (videoEl.webkitRequestFullscreen) videoEl.webkitRequestFullscreen();
        } catch (e) {}
      });
    }

    if (likeBtn) {
      likeBtn.addEventListener('click', () => {
        if (!currentDemo) return;
        const slug = currentDemo.slug;
        if (likedSlugs.includes(slug)) {
          likedSlugs = likedSlugs.filter((s) => s !== slug);
        } else {
          likedSlugs = [...likedSlugs, slug];
        }
        try {
          localStorage.setItem(LIKES_KEY, JSON.stringify(likedSlugs));
        } catch (e) {}
        syncLikeButton(slug);
      });
    }

    if (shareBtn) {
      shareBtn.addEventListener('click', () => {
        if (!currentDemo) return;
        const shareUrl = `${window.location.origin}${window.location.pathname}?demo=${encodeURIComponent(currentDemo.slug)}#web-demos`;
        const showCopied = () => {
          shareBtn.textContent = '✓ Đã chép link';
          clearTimeout(shareResetTimer);
          shareResetTimer = setTimeout(() => {
            shareBtn.textContent = '🔗 Chia sẻ';
          }, 1800);
        };
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(shareUrl).then(showCopied).catch(() => {
            showCopied();
          });
        } else {
          const tmp = document.createElement('textarea');
          tmp.value = shareUrl;
          tmp.style.position = 'fixed';
          tmp.style.opacity = '0';
          document.body.appendChild(tmp);
          tmp.select();
          try { document.execCommand('copy'); } catch (e) {}
          document.body.removeChild(tmp);
          showCopied();
        }
      });
    }

    function handleDemoInquiry() {
      const selected = currentDemo;
      closeDemoPreview();
      const target = document.getElementById('newsletter');
      const emailInput = document.getElementById('newsletter-email');
      const statusEl = document.getElementById('newsletter-status');
      if (target) {
        if (lenisInstance && !reducedMotion) lenisInstance.scrollTo(target);
        else target.scrollIntoView({ behavior: reducedMotion ? 'auto' : 'smooth' });
      }
      if (statusEl && selected) {
        statusEl.textContent = `BẠN ĐANG QUAN TÂM MẪU #${selected.index} — ${selected.title.toUpperCase()}. ĐỂ LẠI EMAIL ĐỂ NHẬN TƯ VẤN.`;
        statusEl.style.color = 'var(--theme-primary-aa)';
      }
      setTimeout(() => emailInput && emailInput.focus(), 420);
    }

    if (inquireBtn) inquireBtn.addEventListener('click', handleDemoInquiry);
    if (quoteBtn) quoteBtn.addEventListener('click', handleDemoInquiry);

    window.addEventListener('keydown', (e) => {
      if (!modal || !modal.classList.contains('is-open')) return;
      if (e.key === 'Escape') closeDemoPreview();
      else if (e.key === 'ArrowLeft') stepModalVideo(-1);
      else if (e.key === 'ArrowRight') stepModalVideo(1);
    });

    renderGrid();

    try {
      const paramSlug = new URLSearchParams(window.location.search).get('demo');
      if (paramSlug && demos.some((x) => x.slug === paramSlug)) {
        openDemoPreview(paramSlug);
      }
    } catch (e) {}
  }

  function startPerfWatchdog() {
    if (prefMode !== 'auto' || perfTier !== 'high' || reducedMotion) return;
    setTimeout(() => {
      if (prefMode !== 'auto' || perfTier !== 'high' || reducedMotion) return;
      let slowWindows = 0;
      function sampleWindow() {
        if (prefMode !== 'auto' || perfTier !== 'high' || reducedMotion) return;
        if (document.visibilityState !== 'visible') {
          setTimeout(sampleWindow, 1200);
          return;
        }
        let frames = 0;
        const start = performance.now();
        function step(now) {
          frames += 1;
          const elapsed = now - start;
          if (elapsed < 700) {
            requestAnimationFrame(step);
            return;
          }
          const fps = (frames * 1000) / elapsed;
          if (fps < 36) {
            slowWindows += 1;
            if (slowWindows >= 2) {
              applyRuntimePerformance('auto', 'lite', false);
              return;
            }
            sampleWindow();
          } else {
            slowWindows = 0;
          }
        }
        requestAnimationFrame(step);
      }
      sampleWindow();
    }, 1800);
  }

  /* ------------------------------------------------------------------------
     9. Boot Sequence
     ------------------------------------------------------------------------ */
  setupThemeSwitcher();
  renderHeroTOC();
  renderStories();
  renderTopics();
  renderSpiralCards();
  renderArchive();
  renderFooterStrip();
  setupWebDemosShowcase();

  runPreloader();
  setupMarquees();
  setupScrollEffects();
  setupSpiralCarousel();
  setupTopicFilters();
  setupArchiveInteractions();
  setupFooterStrip();
  setupModalsAndForms();
  startPerfWatchdog();
})();
