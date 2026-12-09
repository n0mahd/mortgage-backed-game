'use strict';

// Automated UX, layout, accessibility, and copy/jargon auditor shared by
// both `play` (bot.js) and `journeys` (journeys.js).
//
// Findings are logged under dedicated categories (`ux-layout`, `ux-a11y`,
// `ux-copy`) at low severity directly onto `ctx.finding(...)` so they give
// crisp before/after baselines without failing functional runs.

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// Opus UX Lead banned internal-jargon & gratuitous-text patterns.
const COPY_RULES = [
    { id: 'jargon-llc', label: 'Internal term "LLC"', re: /\bLLC\b/ },
    { id: 'jargon-nav', label: 'Internal term "NAV"', re: /\bNAV\b/ },
    { id: 'jargon-corps', label: 'Internal term "Corps"', re: /\bCorps\b/ },
    { id: 'jargon-corporation', label: 'Engine word "corporation"', re: /\bcorporation\b/i },
    { id: 'jargon-new-key', label: 'Internal jargon "New agent key"', re: /\bNew agent key\b/i },
    { id: 'jargon-seat-link', label: 'Internal jargon "Seat link:"', re: /\bSeat link:/i },
    { id: 'jargon-book-value', label: 'Accounting term "book value"', re: /\bbook value\b/i },
    { id: 'jargon-governance', label: 'Internal term "governance"', re: /\bgovernance\b/i },
    { id: 'jargon-insolvency', label: 'Internal term "insolvent/insolvency"', re: /\binsolven(?:t|cy)\b/i },
    { id: 'jargon-liquidation', label: 'Internal term "liquidation"', re: /\bliquidation\b/i },
    { id: 'jargon-parens-plural', label: 'Robotic "(s)" plural', re: /\b(?:share|debt|position|propert(?:y|ies)|player)\(s\)/i },
    { id: 'jargon-executed', label: 'Robotic "executed / completed successfully"', re: /\b(?:executed|completed successfully)\b/i },
    { id: 'jargon-engine-keys', label: 'Engine/payload term leak (Actor/corpId/enum)', re: /\b(?:Actor is not a player|acting player|corpId|player_name|pay_down|interest_only)\b/ },
    { id: 'jargon-controlling-holder', label: 'Lawyerly "controlling shareholder"', re: /\bcontrolling shareholder\b/i },
    { id: 'jargon-engine-error', label: 'Engine state-machine copy', re: /\b(?:Resolve auction|Unknown action type|Not the current player)\b/i },
    { id: 'jargon-colour', label: 'UK spelling "colour"', re: /\bcolour\b/i },
    { id: 'jargon-still-solvent', label: 'Dead chrome "still solvent"', re: /\bstill solvent\b/i },
    { id: 'jargon-back-to-lobby', label: 'Stale "Back to Lobby" copy', re: /\bBack to Lobby\b/ },
    { id: 'jargon-propose-tx', label: 'Stale "Propose Transaction" copy', re: /\bPropose Transaction\b/ },
    { id: 'jargon-false-deed', label: 'False landing deed rule copy', re: /Maximum leverage:\s*∞|Set your own share price:\s*Any/i },
    { id: 'jargon-4dec-price', label: 'Unreadable 3+ decimal share price', re: /\$0\.\d{3,}/ },
    { id: 'jargon-raw-json', label: 'Raw JSON rendered in UI/log', re: /\{"[A-Za-z0-9_]+":/ },
    { id: 'jargon-broken-value', label: 'Rendered undefined/NaN/[object Object]', re: /\b(?:undefined|NaN)\b|\[object Object\]/ },
    { id: 'jargon-double-period', label: 'Double period punctuation ("..")', re: /[A-Za-z]\.\.(?!\.)/ },
    { id: 'jargon-empty-chrome', label: 'Empty dead-chrome placeholder', re: /Before your first turn|No money in or out\./i },
];

// Runs inside the browser page to gather layout, occlusion, a11y, and copy snapshots.
function inspectPageInDom() {
    const vw = document.documentElement.clientWidth;
    const vh = window.innerHeight;
    const sw = Math.max(document.documentElement.scrollWidth, document.body ? document.body.scrollWidth : 0);

    const isVisible = el => {
        if (!el || el.hidden) return false;
        const style = getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
        const rect = el.getBoundingClientRect();
        return rect.width > 0.5 && rect.height > 0.5;
    };

    const hasHorizontalScrollAncestor = el => {
        for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) {
            const ox = getComputedStyle(a).overflowX;
            if (ox === 'auto' || ox === 'scroll' || ox === 'hidden' || ox === 'clip') return true;
        }
        return false;
    };

    const desc = el => {
        const tag = el.tagName.toLowerCase();
        const id = el.id ? `#${el.id}` : '';
        const cls = typeof el.className === 'string' && el.className.trim()
            ? '.' + el.className.trim().split(/\s+/).slice(0, 2).join('.')
            : '';
        const text = (el.innerText || el.value || '').replace(/\s+/g, ' ').trim().slice(0, 36);
        return `${tag}${id}${cls}${text ? ` "${text}"` : ''}`;
    };

    // 1. Horizontal overflow & right-edge clipping
    const clippedRight = [];
    for (const el of document.querySelectorAll('body *')) {
        if (clippedRight.length >= 4) break;
        if (!isVisible(el) || el.children.length > 3) continue;
        const r = el.getBoundingClientRect();
        if ((r.right > vw + 1.5 || r.left < -1.5) && !hasHorizontalScrollAncestor(el)) {
            clippedRight.push(`${desc(el)} right=${Math.round(r.right)}/${vw}`);
        }
    }

    // 2. Stat-cell / seat-row overflow (.player-stats > div, .seat-summary)
    const statOverflows = [];
    for (const row of document.querySelectorAll('.player-stats, .seat-summary')) {
        if (!isVisible(row)) continue;
        const cells = [...row.children].filter(isVisible);
        for (let i = 0; i < cells.length; i++) {
            const cell = cells[i];
            if (cell.scrollWidth > cell.clientWidth + 2) {
                statOverflows.push(`${desc(cell)} scroll=${cell.scrollWidth}>client=${cell.clientWidth}`);
            }
            if (i + 1 < cells.length) {
                const a = cell.getBoundingClientRect();
                const b = cells[i + 1].getBoundingClientRect();
                if (a.right > b.left + 1 && Math.abs(a.top - b.top) < 10) {
                    statOverflows.push(`overlap ${desc(cell)} & ${desc(cells[i + 1])}`);
                }
            }
        }
    }

    // 3. Sticky column / vertical clipping on .moves-grid / .move-tools and primary turn CTAs
    const verticalClips = [];
    const gameSection = document.querySelector('#game.section.active');
    if (gameSection && isVisible(gameSection) && !document.querySelector('.modal.active')) {
        const stickyHost = document.querySelector('.game-layout-main');
        const stickyStyle = stickyHost ? getComputedStyle(stickyHost) : null;
        const isStickyCol = stickyStyle && stickyStyle.position === 'sticky' && vw >= 900;
        const movesBar = gameSection.querySelector('.move-tools, .moves-grid');
        if (movesBar && isVisible(movesBar) && isStickyCol) {
            const r = movesBar.getBoundingClientRect();
            const hasScroll = stickyHost.scrollHeight > stickyHost.clientHeight + 4 && ['auto', 'scroll'].includes(stickyStyle.overflowY);
            if (r.bottom > vh + 2 && !hasScroll) {
                verticalClips.push(`${desc(movesBar)} bottom=${Math.round(r.bottom)} exceeds sticky viewport vh=${vh} without scroll`);
            }
        }
        // Check if primary CTAs are clipped by an overflow:hidden ancestor
        for (const sel of ['[data-game-action="open-debt"]', '[data-game-action="roll-dice"]', '[data-game-action="end-turn"]', '[data-game-action="buy-property"]']) {
            const btn = gameSection.querySelector(sel);
            if (!btn || !isVisible(btn)) continue;
            const br = btn.getBoundingClientRect();
            for (let a = btn.parentElement; a && a !== document.body; a = a.parentElement) {
                const s = getComputedStyle(a);
                if (s.overflowY === 'hidden' || s.overflowY === 'clip') {
                    const ar = a.getBoundingClientRect();
                    if (br.bottom > ar.bottom + 2 || br.top < ar.top - 2) {
                        verticalClips.push(`${desc(btn)} clipped by ${desc(a)}`);
                        break;
                    }
                }
            }
        }
    }

    // 4. Fixed .nav-tabs occlusion & grid symmetry
    const navIssues = [];
    const navTabs = document.querySelector('.nav-tabs');
    if (navTabs && isVisible(navTabs)) {
        const nr = navTabs.getBoundingClientRect();
        const visibleTabs = [...navTabs.querySelectorAll('.nav-tab')].filter(isVisible);
        if (visibleTabs.length >= 2) {
            const totalTabW = visibleTabs.reduce((acc, t) => acc + t.getBoundingClientRect().width, 0);
            if (nr.width > 100 && totalTabW < nr.width * 0.85) {
                navIssues.push(`.nav-tabs empty slot: ${visibleTabs.length} visible tabs fill ${Math.round(totalTabW)}/${Math.round(nr.width)}px`);
            }
        }
        if (getComputedStyle(navTabs).position === 'fixed' && !document.querySelector('.modal.active')) {
            const remainingScroll = Math.max(0, document.documentElement.scrollHeight - (window.scrollY + vh));
            const ctas = document.querySelectorAll('.section.active button.btn-primary, .section.active button.btn-success, .section.active button.btn-danger');
            for (const btn of ctas) {
                if (!isVisible(btn) || navTabs.contains(btn)) continue;
                const br = btn.getBoundingClientRect();
                if (br.top < nr.bottom && br.bottom > nr.top + 4 && br.bottom <= vh + 2 && (br.bottom - remainingScroll) > nr.top + 4) {
                    navIssues.push(`${desc(btn)} occluded by fixed .nav-tabs`);
                    break;
                }
            }
        }
    }

    // 5. Open modal checks: horizontal overflow, vertical CTA reachability, duplicate CTAs, a11y
    const modalIssues = [];
    const a11yIssues = [];
    const activeModal = document.querySelector('.modal.active');
    if (activeModal && isVisible(activeModal)) {
        const content = activeModal.querySelector('.modal-content') || activeModal;
        if (content.scrollWidth > content.clientWidth + 2) {
            modalIssues.push(`${desc(activeModal)} content overflows horizontally (${content.scrollWidth}>${content.clientWidth})`);
        }
        // Accessibility: role="dialog", aria-modal="true", visible close button
        const hasDialogRole = activeModal.getAttribute('role') === 'dialog' || content.getAttribute('role') === 'dialog';
        const hasAriaModal = activeModal.getAttribute('aria-modal') === 'true' || content.getAttribute('aria-modal') === 'true';
        if (!hasDialogRole) a11yIssues.push(`${desc(activeModal)} missing role="dialog"`);
        if (!hasAriaModal) a11yIssues.push(`${desc(activeModal)} missing aria-modal="true"`);

        const closeBtn = activeModal.querySelector('[data-close-modal], [data-dialog-cancel], [data-decision="deny"], button[aria-label*="close" i], #cancel-create-room-btn, #set-password-cancel-btn, #agent-invite-close-btn, #manage-room-close-btn, #back-to-lobby-btn')
            || [...activeModal.querySelectorAll('button')].find(b => /^(close|cancel|done|decline|not now|ok|got it|×)$/i.test((b.innerText || '').trim()));
        if (!closeBtn || !isVisible(closeBtn)) {
            a11yIssues.push(`${desc(activeModal)} has no visible close control`);
        }

        // Duplicate identical visible data-game-action buttons for same entity
        const seenActions = new Map();
        for (const btn of activeModal.querySelectorAll('button[data-game-action]')) {
            if (!isVisible(btn)) continue;
            const key = `${btn.dataset.gameAction}|${btn.dataset.corpId || ''}|${btn.dataset.propertyId || ''}|${btn.dataset.offerId || ''}|${btn.dataset.mergerId || ''}|${btn.dataset.approve || ''}|${btn.dataset.delta || ''}|${btn.dataset.tab || ''}`;
            const prev = seenActions.get(key);
            if (prev) {
                modalIssues.push(`${desc(activeModal)} renders duplicate visible action "${btn.dataset.gameAction}"`);
                break;
            }
            seenActions.set(key, btn);
        }

        // Primary submit button visibility check (below viewport fold without scrolling)
        const primarySubmit = activeModal.querySelector('#process-debt-btn, #create-ipo-btn, #confirm-purchase-btn, #confirm-house-purchase-btn, #send-property-offer-btn, #add-cash-to-corp-btn, #mergerSendBtn');
        if (primarySubmit && isVisible(primarySubmit)) {
            const pr = primarySubmit.getBoundingClientRect();
            if (pr.bottom > vh + 4) {
                modalIssues.push(`${desc(activeModal)} primary button ${desc(primarySubmit)} sits below fold (bottom=${Math.round(pr.bottom)} > vh=${vh})`);
            }
        }
    }

    // 6. Unlabeled visible form controls (inputs/selects)
    const root = activeModal && isVisible(activeModal) ? activeModal : document.body;
    let unlabeledCount = 0;
    const unlabeledSamples = [];
    for (const el of root.querySelectorAll('input:not([type="hidden"]), select, textarea')) {
        if (!isVisible(el)) continue;
        const hasAria = !!(el.getAttribute('aria-label') || el.getAttribute('aria-labelledby'));
        const hasFor = !!(el.id && document.querySelector(`label[for="${CSS.escape(el.id)}"]`));
        const hasWrap = !!el.closest('label');
        if (!hasAria && !hasFor && !hasWrap) {
            unlabeledCount++;
            if (unlabeledSamples.length < 3) unlabeledSamples.push(desc(el));
        }
    }
    if (unlabeledCount > 0) {
        a11yIssues.push(`${unlabeledCount} visible input(s) lack a label: ${unlabeledSamples.join(', ')}`);
    }

    // 7. Visible text & literal "Action" dock button check for copy/jargon scan
    const actionButtonLiteral = [...document.querySelectorAll('#game.section.active button')]
        .some(b => isVisible(b) && (b.innerText || '').trim() === 'Action');

    // 8. Light tabletop color-scheme guard (zero dark mode)
    const metaColorScheme = document.querySelector('meta[name="color-scheme"]')?.getAttribute('content') || '';
    const computedColorScheme = getComputedStyle(document.documentElement).colorScheme || '';
    const colorSchemeOk = /\bonly\s+light\b/i.test(metaColorScheme) && !/\bdark\b/i.test(computedColorScheme);

    const bodyText = (document.body ? document.body.innerText : '').slice(0, 30000);
    const logText = (document.querySelector('#full-game-log')?.innerText || '').slice(0, 15000);

    return {
        vw, vh, sw,
        clippedRight,
        statOverflows,
        verticalClips,
        navIssues,
        modalIssues,
        a11yIssues,
        actionButtonLiteral,
        colorSchemeOk,
        metaColorScheme,
        computedColorScheme,
        bodyText,
        logText,
        activeModalId: activeModal ? (activeModal.id || 'modal') : null,
    };
}

function scanCopyText(text) {
    const hits = [];
    if (!text) return hits;
    for (const rule of COPY_RULES) {
        const m = rule.re.exec(text);
        if (m) {
            const start = Math.max(0, m.index - 24);
            const excerpt = text.slice(start, Math.min(text.length, m.index + m[0].length + 28)).replace(/\s+/g, ' ').trim();
            hits.push({ id: rule.id, label: rule.label, match: m[0], excerpt });
        }
    }
    return hits;
}

// Reusable audit gate for both `play` and `journeys`.
// Records low-severity findings into `ctx.finding` under ux-layout / ux-a11y / ux-copy
// so functional runs stay green while capturing exact before/after UX counts.
async function uxAuditPage(ctx, page, contextLabel, { seat = null, widths = null, checkEscape = false } = {}) {
    if (!ctx || !page || page.isClosed()) return { ok: true, counts: {} };
    const counts = { layout: 0, a11y: 0, copy: 0 };
    const record = (category, title, detail) => {
        if (category === 'ux-layout') counts.layout++;
        else if (category === 'ux-a11y') counts.a11y++;
        else if (category === 'ux-copy') counts.copy++;
        ctx.finding({ severity: 'low', category, seat, title, detail });
    };

    const runOnce = async (widthTag) => {
        const res = await page.evaluate(inspectPageInDom).catch(() => null);
        if (!res) return null;
        const suffix = widthTag ? ` (${widthTag})` : ` (${res.vw}px)`;
        if (res.sw > res.vw + 1.5 || res.clippedRight.length) {
            record(
                'ux-layout',
                `Horizontal overflow on ${contextLabel}${suffix}`,
                `page ${res.sw}px in ${res.vw}px viewport${res.clippedRight.length ? `; clipped: ${res.clippedRight.join('; ')}` : ''}`,
            );
        }
        if (res.statOverflows.length) {
            record('ux-layout', `Stat cell overflow on ${contextLabel}${suffix}`, res.statOverflows.slice(0, 3).join('; '));
        }
        if (res.verticalClips.length) {
            record('ux-layout', `Vertical / sticky clipping on ${contextLabel}${suffix}`, res.verticalClips.slice(0, 3).join('; '));
        }
        if (res.navIssues.length) {
            record('ux-layout', `Navigation bar issue on ${contextLabel}${suffix}`, res.navIssues.slice(0, 3).join('; '));
        }
        if (res.modalIssues.length) {
            record('ux-layout', `Modal layout issue on ${contextLabel}${suffix}`, res.modalIssues.slice(0, 3).join('; '));
        }
        if (res.a11yIssues.length) {
            for (const msg of res.a11yIssues) {
                record('ux-a11y', `A11y gap on ${contextLabel}`, msg);
            }
        }
        if (res.colorSchemeOk === false) {
            record('ux-a11y', `Color-scheme not locked to light on ${contextLabel}`, `meta="${res.metaColorScheme}" computed="${res.computedColorScheme}"`);
        }
        return res;
    };

    let lastRes = null;
    if (Array.isArray(widths) && widths.length) {
        const original = page.viewportSize();
        for (const w of widths) {
            const h = w >= 1000 ? 800 : 760;
            await page.setViewportSize({ width: w, height: h }).catch(() => {});
            await sleep(160);
            lastRes = await runOnce(`${w}px`);
        }
        if (original) {
            await page.setViewportSize(original).catch(() => {});
            await sleep(80);
        }
    } else {
        lastRes = await runOnce(null);
    }

    if (lastRes) {
        const copyHits = scanCopyText(lastRes.bodyText + '\n' + lastRes.logText);
        for (const hit of copyHits) {
            record('ux-copy', `${hit.label} on ${contextLabel}`, `"${hit.excerpt}"`);
        }
        if (lastRes.actionButtonLiteral) {
            record('ux-copy', `Vague literal "Action" button on ${contextLabel}`, 'Primary turn dock button reads "Action" instead of Buy/Auction');
        }
        if (checkEscape && lastRes.activeModalId && lastRes.activeModalId !== 'winnerModal') {
            await page.keyboard.press('Escape').catch(() => {});
            await sleep(250);
            const stillOpen = await page.locator('.modal.active').isVisible().catch(() => false);
            if (stillOpen) {
                record('ux-a11y', `Escape did not close modal on ${contextLabel}`, `#${lastRes.activeModalId} stayed open after Escape`);
            }
        }
    }

    return { ok: counts.layout + counts.a11y + counts.copy === 0, counts };
}

module.exports = { uxAuditPage, scanCopyText, COPY_RULES };
