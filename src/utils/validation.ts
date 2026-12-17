/**
 * Synchronizes aria-invalid and error aria-describedby references with CSS :user-invalid,
 * with a fallback tracker for browsers lacking :user-invalid support.
 */
export function initAccessibleValidation(root: Document | HTMLElement = document): () => void {
  const supportsUserInvalid = typeof CSS !== 'undefined' && CSS.supports?.('selector(:user-invalid)');
  const dirtyState = new WeakMap<Element, { hasInteracted: boolean; hasBlurred: boolean }>();
  const flagged = new WeakSet<Element>();
  const announced = new WeakSet<Element>();

  const announcer = document.createElement('div');
  announcer.setAttribute('aria-live', 'polite');
  announcer.classList.add('visually-hidden');
  document.body.append(announcer);

  let announceTimer: ReturnType<typeof setTimeout> | undefined;
  let announcedField: Element | undefined;

  const linkError = (el: HTMLElement, shown: boolean) => {
    const errorId = el.dataset.error;
    if (!errorId) return;
    const ids = (el.getAttribute('aria-describedby') || '')
      .split(/\s+/)
      .filter((id) => id && id !== errorId);
    if (shown) ids.push(errorId);
    if (ids.length) el.setAttribute('aria-describedby', ids.join(' '));
    else el.removeAttribute('aria-describedby');
  };

  const spokenText = (node: Element) => {
    const copy = node.cloneNode(true) as Element;
    copy.querySelectorAll('[aria-hidden="true"]').forEach((n) => n.remove());
    copy.querySelectorAll('[role="img"][aria-label]').forEach((n) => {
      n.replaceWith(`${n.getAttribute('aria-label')}: `);
    });
    return (copy.textContent || '').replace(/\s+/g, ' ').trim();
  };

  const announceError = (el: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement) => {
    const errorId = el.dataset.error;
    if (!errorId) return;
    const error = document.getElementById(errorId);
    if (!error) return;
    const label = el.labels?.[0] ? `${spokenText(el.labels[0])}: ` : '';
    clearTimeout(announceTimer);
    announcer.textContent = '';
    announcedField = el;
    announceTimer = setTimeout(() => {
      announcer.textContent = label + spokenText(error);
    }, 500);
  };

  const isField = (el: EventTarget | null): el is HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement =>
    el instanceof HTMLElement && el.matches('input, select, textarea');

  const syncAria = (el: EventTarget | null, announce = false) => {
    if (!isField(el)) return;
    let invalid = false;

    if (supportsUserInvalid) {
      invalid = el.matches(':user-invalid');
    } else {
      const state = dirtyState.get(el);
      invalid = Boolean(state?.hasInteracted && state?.hasBlurred && !el.validity.valid);
      el.classList.toggle('user-invalid-fallback', invalid);
      el.classList.toggle('user-valid-fallback', Boolean(state?.hasInteracted && state?.hasBlurred && el.validity.valid));
    }

    if (invalid) {
      if (announce && !announced.has(el)) {
        announceError(el);
        announced.add(el);
      }
      el.setAttribute('aria-invalid', 'true');
      linkError(el, true);
      flagged.add(el);
    } else if (flagged.has(el) || el.getAttribute('aria-invalid') !== 'true') {
      el.setAttribute('aria-invalid', 'false');
      linkError(el, false);
      flagged.delete(el);
      announced.delete(el);
      if (announcedField === el) {
        clearTimeout(announceTimer);
        announcer.textContent = '';
      }
    }
  };

  root.querySelectorAll('input, select, textarea').forEach((el) => syncAria(el));

  const onBlur = (e: Event) => {
    if (isField(e.target) && !supportsUserInvalid) {
      const st = dirtyState.get(e.target) ?? { hasInteracted: false, hasBlurred: false };
      st.hasBlurred = true;
      dirtyState.set(e.target, st);
    }
    syncAria(e.target, true);
  };

  const onInput = (e: Event) => {
    if (isField(e.target)) {
      if (!supportsUserInvalid) {
        const st = dirtyState.get(e.target) ?? { hasInteracted: false, hasBlurred: false };
        st.hasInteracted = true;
        dirtyState.set(e.target, st);
      }
      if (e.target.hasAttribute('aria-invalid')) syncAria(e.target);
    }
  };

  const onChange = (e: Event) => {
    if (isField(e.target) && !supportsUserInvalid) {
      const st = dirtyState.get(e.target) ?? { hasInteracted: false, hasBlurred: false };
      st.hasInteracted = true;
      dirtyState.set(e.target, st);
    }
    syncAria(e.target, true);
  };

  const onInvalid = (e: Event) => {
    if (isField(e.target)) {
      if (!supportsUserInvalid) {
        dirtyState.set(e.target, { hasInteracted: true, hasBlurred: true });
      }
      announced.add(e.target);
      syncAria(e.target);
    }
  };

  const onReset = (e: Event) => {
    const form = e.target;
    if (!(form instanceof HTMLFormElement)) return;
    setTimeout(() => {
      for (const control of Array.from(form.elements)) {
        dirtyState.delete(control);
        control.classList.remove('user-invalid-fallback', 'user-valid-fallback');
        syncAria(control);
      }
    });
  };

  root.addEventListener('blur', onBlur, true);
  root.addEventListener('input', onInput, true);
  root.addEventListener('change', onChange, true);
  root.addEventListener('invalid', onInvalid, true);
  root.addEventListener('reset', onReset, true);

  return () => {
    clearTimeout(announceTimer);
    announcer.remove();
    root.removeEventListener('blur', onBlur, true);
    root.removeEventListener('input', onInput, true);
    root.removeEventListener('change', onChange, true);
    root.removeEventListener('invalid', onInvalid, true);
    root.removeEventListener('reset', onReset, true);
  };
}
