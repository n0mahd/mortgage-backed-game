// Shared DOM and presentation helpers for the "Light Banknote Tabletop" design system:
// escaping, money, dice, toasts, copy to clipboard, page-load errors, and dialogs
// (every .modal gets dialog semantics, a close button, Escape and backdrop dismissal;
// confirmDialog/promptDialog replace the browser's confirm() and prompt(), and
// showSheetError puts a refusal inside the open sheet instead of alert()).
// Classic script: load after api.js and before page scripts. See documents/design-system.md.

// Safe for HTML text and quoted attribute values alike.
function escapeHtml(text) {
    return String(text ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function formatTimeAgo(dateString) {
    const date = new Date(dateString);
    const now = new Date();
    const seconds = Math.floor((now - date) / 1000);

    if (seconds < 60) return 'just now';
    if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
    if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
    if (seconds < 604800) return `${Math.floor(seconds / 86400)}d ago`;
    return date.toLocaleDateString();
}

// Replaces the page's content (under the app bar, so any "Loading…" spinner
// goes too) with the error and a Try again button.
function showPageLoadError(message) {
    const contents = [...document.querySelectorAll('.content')];
    const content = contents.find(el => el.offsetParent !== null) || contents[0];
    const notice = document.createElement('div');
    notice.className = 'turn-warning danger';
    notice.setAttribute('role', 'alert');
    const text = document.createElement('p');
    text.textContent = message;
    const retry = document.createElement('button');
    retry.className = 'btn btn-primary btn-sm';
    retry.textContent = 'Try again';
    retry.addEventListener('click', () => window.location.reload());
    notice.append(text, retry);
    if (content) {
        content.replaceChildren(notice);
        content.style.display = '';
    } else {
        document.body.prepend(notice);
    }
}

// Copies text to the clipboard. Resolves true when it worked; older browsers
// fall back to execCommand('copy') on a hidden textarea.
async function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
        try {
            await navigator.clipboard.writeText(text);
            return true;
        } catch {}
    }
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    try {
        return document.execCommand('copy');
    } catch {
        return false;
    } finally {
        textarea.remove();
    }
}

// Flashes a transient "Copied" state on a copy button without losing its idle
// label when clicked repeatedly.
function flashCopied(button, doneLabel = 'Copied') {
    if (!button) return;
    if (!button.dataset.copyLabel) button.dataset.copyLabel = button.textContent;
    clearTimeout(button._copyTimer);
    button.textContent = doneLabel;
    button.classList.add('is-done');
    button._copyTimer = setTimeout(() => {
        button.textContent = button.dataset.copyLabel;
        button.classList.remove('is-done');
    }, 2000);
}

// $1,500 for whole amounts, $1,512.50 when cents matter. Negative values keep the sign.
function formatMoney(value) {
    const amount = Number(value || 0);
    const hasCents = Math.round(amount * 100) % 100 !== 0;
    const formatted = Math.abs(amount).toLocaleString('en-US', {
        minimumFractionDigits: hasCents ? 2 : 0,
        maximumFractionDigits: 2,
    });
    return `${amount < 0 ? '−' : ''}$${formatted}`;
}

function playerInitials(name) {
    const parts = String(name || '?').trim().split(/\s+/).filter(Boolean);
    const letters = parts.length > 1 ? parts[0][0] + parts[1][0] : String(parts[0] || '?').slice(0, 2);
    return letters.toUpperCase();
}

// Pip layout per face on a 3x3 grid (cells 1-9, reading order).
const DIE_PIP_CELLS = {
    1: [5],
    2: [3, 7],
    3: [3, 5, 7],
    4: [1, 3, 7, 9],
    5: [1, 3, 5, 7, 9],
    6: [1, 3, 4, 6, 7, 9],
};

function renderDieFace(value, extraClass = '') {
    const face = Number(value);
    const cells = DIE_PIP_CELLS[face];
    if (!cells) {
        return `<span class="die-face is-blank ${extraClass}" aria-hidden="true"></span>`;
    }
    const pips = Array.from({ length: 9 }, (_, i) =>
        `<i class="${cells.includes(i + 1) ? 'pip' : ''}"></i>`
    ).join('');
    return `<span class="die-face ${extraClass}" aria-hidden="true">${pips}</span>`;
}

function renderDicePair(dice, { rolling = false } = {}) {
    const hasDice = Array.isArray(dice) && dice.length >= 2;
    const label = hasDice ? `Rolled ${dice[0]} and ${dice[1]}, total ${dice[0] + dice[1]}` : 'Not rolled yet';
    return `<span class="dice-pair${rolling ? ' is-rolling' : ''}" role="img" aria-label="${label}">
        ${renderDieFace(hasDice ? dice[0] : null)}${renderDieFace(hasDice ? dice[1] : null)}
    </span>`;
}

// Toasts stack at the top, under the status bar, and announce politely.
function showToast(message, tone = 'info') {
    let region = document.getElementById('toast-region');
    if (!region) {
        region = document.createElement('div');
        region.id = 'toast-region';
        region.className = 'toast-region';
        region.setAttribute('role', 'status');
        region.setAttribute('aria-live', 'polite');
        document.body.appendChild(region);
    }
    const toast = document.createElement('div');
    toast.className = `toast toast-${tone}`;
    toast.textContent = message;
    region.appendChild(toast);
    setTimeout(() => {
        toast.classList.add('is-leaving');
        setTimeout(() => toast.remove(), 260);
    }, 3500);
}

// ── Dialogs ──────────────────────────────────────────────────────
// A .modal is open while it has the `active` class. Each gets role="dialog",
// aria-modal and a name from its header, plus a close button that stays in view
// while the sheet scrolls. Escape, a tap on the backdrop and the close button all
// "cancel" the top dialog: they click its own cancel control (a [data-close-modal]
// or [data-dialog-cancel] button) so the page's close logic runs, or just hide it.
// Dialogs marked data-modal-static (an answer is needed) ignore Escape and backdrop.

const CLOSE_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';
let dialogsReady = false;
const dialogReturnFocus = new WeakMap();

function enhanceDialog(modal) {
    if (!modal || modal.dataset.dialogReady) return;
    modal.dataset.dialogReady = 'true';
    modal.setAttribute('role', modal.getAttribute('role') || 'dialog');
    modal.setAttribute('aria-modal', 'true');
    const content = modal.querySelector('.modal-content') || modal;
    const header = content.querySelector('.modal-header');
    if (header && !modal.hasAttribute('aria-labelledby') && !modal.hasAttribute('aria-label')) {
        if (!header.id) header.id = `${modal.id || 'dialog'}-title`;
        modal.setAttribute('aria-labelledby', header.id);
    }
    if (modal.hasAttribute('data-modal-static')) return;
    const bar = document.createElement('div');
    bar.className = 'modal-close-bar';
    bar.innerHTML = `<button type="button" class="modal-close" data-dialog-dismiss aria-label="Close">${CLOSE_ICON}</button>`;
    content.prepend(bar);
}

function enhanceDialogs(root = document) {
    root.querySelectorAll('.modal').forEach(enhanceDialog);
}

function topOpenDialog() {
    return Array.from(document.querySelectorAll('.modal.active')).pop() || null;
}

// Cancels a dialog the way its own Cancel/Done button would.
function dismissDialog(modal) {
    if (!modal) return;
    const cancel = modal.querySelector('[data-close-modal], [data-dialog-cancel]');
    if (cancel) cancel.click();
    else modal.classList.remove('active');
}

function openDialog(modalOrId) {
    const modal = typeof modalOrId === 'string' ? document.getElementById(modalOrId) : modalOrId;
    if (!modal) return;
    enhanceDialog(modal);
    modal.classList.add('active');
}

function closeDialog(modalOrId) {
    const modal = typeof modalOrId === 'string' ? document.getElementById(modalOrId) : modalOrId;
    if (modal) modal.classList.remove('active');
}

// Focus moves into a dialog when it opens and back to where it was when it closes.
function trackDialogFocus(modal, opened) {
    if (opened) {
        // A refusal shown last time the sheet was open doesn't belong to this visit.
        modal.querySelectorAll('.sheet-error').forEach(note => note.remove());
        dialogReturnFocus.set(modal, document.activeElement);
        requestAnimationFrame(() => {
            if (!modal.classList.contains('active') || modal.contains(document.activeElement)) return;
            const target = modal.querySelector('.modal-close') || modal.querySelector('button, [href], input, select, textarea');
            target?.focus({ preventScroll: true });
        });
    } else {
        const back = dialogReturnFocus.get(modal);
        dialogReturnFocus.delete(modal);
        if (back && document.contains(back) && typeof back.focus === 'function') back.focus({ preventScroll: true });
    }
}

function setupDialogs() {
    enhanceDialogs();
    if (dialogsReady) return;
    dialogsReady = true;
    document.addEventListener('keydown', (event) => {
        if (event.key !== 'Escape') return;
        const modal = topOpenDialog();
        if (!modal || modal.hasAttribute('data-modal-static')) return;
        event.preventDefault();
        dismissDialog(modal);
    });
    document.addEventListener('click', (event) => {
        const dismiss = event.target.closest('[data-dialog-dismiss]');
        if (dismiss) {
            dismissDialog(dismiss.closest('.modal'));
            return;
        }
        const modal = event.target.classList?.contains('modal') ? event.target : null;
        if (modal && modal === topOpenDialog() && !modal.hasAttribute('data-modal-static')) dismissDialog(modal);
    });
    // Dialogs added later (rejoin prompt, confirm sheet) get the same treatment.
    new MutationObserver(records => {
        for (const record of records) {
            if (record.type === 'childList') {
                record.addedNodes.forEach(node => {
                    if (node.nodeType !== 1) return;
                    if (node.classList.contains('modal')) enhanceDialog(node);
                    else if (node.querySelector) enhanceDialogs(node);
                });
            } else if (record.target.classList?.contains('modal')) {
                const opened = record.target.classList.contains('active');
                const was = /\bactive\b/.test(record.oldValue || '');
                if (opened !== was) trackDialogFocus(record.target, opened);
            }
        }
    }).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'], attributeOldValue: true });
}

// The in-app confirm: a small sheet with the question, a confirm and a Cancel.
// Resolves true when confirmed; Escape, the backdrop and Cancel resolve false.
function confirmDialog({ title, message = '', confirmLabel = 'Continue', cancelLabel = 'Cancel', danger = false } = {}) {
    return askDialog({ title, message, confirmLabel, cancelLabel, danger });
}

// The in-app prompt: resolves the trimmed text, or null when cancelled.
function promptDialog({ title, label, value = '', confirmLabel = 'Save', maxLength } = {}) {
    return askDialog({ title, confirmLabel, cancelLabel: 'Cancel', field: { label: label || title, value, maxLength } });
}

function askDialog({ title, message, confirmLabel, cancelLabel, danger, field }) {
    setupDialogs();
    document.getElementById('confirmDialog')?.remove();
    const modal = document.createElement('div');
    modal.className = 'modal confirm-dialog';
    modal.id = 'confirmDialog';
    modal.innerHTML = `
        <div class="modal-content">
            <div class="modal-header" id="confirmDialogTitle">${escapeHtml(title || 'Are you sure?')}</div>
            ${message ? `<p class="modal-hint">${escapeHtml(message)}</p>` : ''}
            ${field ? `
                <div class="form-group">
                    <label for="confirmDialogInput">${escapeHtml(field.label)}</label>
                    <input type="text" id="confirmDialogInput" value="${escapeHtml(field.value)}" autocomplete="off"${field.maxLength ? ` maxlength="${Number(field.maxLength)}"` : ''}>
                </div>` : ''}
            <div class="sheet-actions">
                <button type="button" class="btn ${danger ? 'btn-danger is-confirm' : 'btn-primary'}" data-confirm-ok>${escapeHtml(confirmLabel)}</button>
                <button type="button" class="btn btn-secondary" data-dialog-cancel>${escapeHtml(cancelLabel)}</button>
            </div>
        </div>`;
    document.body.appendChild(modal);
    enhanceDialog(modal);
    return new Promise(resolve => {
        const input = modal.querySelector('#confirmDialogInput');
        const finish = (answer) => {
            modal.classList.remove('active');
            setTimeout(() => modal.remove(), 0);
            resolve(answer);
        };
        modal.querySelector('[data-confirm-ok]').addEventListener('click', () => finish(field ? input.value.trim() : true));
        modal.querySelector('[data-dialog-cancel]').addEventListener('click', () => finish(field ? null : false));
        input?.addEventListener('keydown', event => {
            if (event.key === 'Enter') { event.preventDefault(); finish(input.value.trim()); }
        });
        modal.classList.add('active');
        requestAnimationFrame(() => (input || modal.querySelector('[data-confirm-ok]')).focus({ preventScroll: true }));
    });
}

// A refusal or a missing field, said inside the sheet it belongs to (above its
// buttons, announced by screen readers). An empty message clears it.
function showSheetError(modalOrId, message) {
    const modal = typeof modalOrId === 'string' ? document.getElementById(modalOrId) : modalOrId;
    if (!modal) {
        if (message) showToast(message, 'error');
        return;
    }
    const content = modal.querySelector('.modal-content') || modal;
    let note = content.querySelector(':scope > .sheet-error');
    if (!message) {
        note?.remove();
        return;
    }
    if (!note) {
        note = document.createElement('p');
        note.className = 'sheet-error';
        note.setAttribute('role', 'alert');
        const actions = content.querySelector(':scope > .sheet-actions');
        if (actions) actions.before(note); else content.appendChild(note);
    }
    note.textContent = message;
}

// Where a failed action is reported: in the open sheet if there is one, else a toast.
function reportActionError(message) {
    const modal = topOpenDialog();
    if (modal && modal.id !== 'confirmDialog') showSheetError(modal, message);
    else showToast(message, 'error');
}

if (typeof document !== 'undefined' && document.addEventListener) {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', setupDialogs);
    else setupDialogs();
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = { formatMoney, playerInitials, renderDieFace, renderDicePair };
}
