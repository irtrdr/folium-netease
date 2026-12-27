import type { FoliumClientApi, FoliumRegistryHandle } from '@folia/folium';

// The progress slot is shared by the collapsed bar, the expanded controls and Lattice.
// Keep the same button (and keyboard focus) while its mode changes.
export type Mode = 'order' | 'shuffle' | 'one' | 'heartbeat';
export const nextMode: Record<Mode, Mode> = { order: 'shuffle', shuffle: 'one', one: 'heartbeat', heartbeat: 'order' };
const paths: Record<Mode, string> = {
    order: 'M14.5 2 18 5.5 14.5 9M18 5.5H9.5a7 7 0 1 0 0 14H14a7 7 0 0 0 7-7v-2',
    shuffle: 'M3 6h2c5 0 9 12 14 12h2m-3-3 3 3-3 3M3 18h2c2 0 3.6-1.8 5-3.6M14 9.6C15.4 7.8 17 6 19 6h2m-3-3 3 3-3 3',
    one: 'M14.5 2 18 5.5 14.5 9M18 5.5H9.5a7 7 0 1 0 0 14H14a7 7 0 0 0 7-7v-2M9.5 11.5l2.4-1.8v6',
    heartbeat: 'M21 11c-.7 3-4 6-9 10C6 16.5 2.5 13 2.5 9a5.2 5.2 0 0 1 9.5-3 5 5 0 0 1 2.5-1.9M18.8 2l.8 2.3 2.4.8-2.4.8-.8 2.4-.8-2.4-2.3-.8 2.3-.8zM12 9v5m-2.5-2.5h5',
};

export function modeButton(folium: FoliumClientApi, cycle: () => Promise<void>) {
    const { registries, i18n } = folium;
    let current: Mode | undefined;
    let pending = false;
    let button: FoliumRegistryHandle | undefined;
    let command: FoliumRegistryHandle | undefined;
    const views = new Set<() => void>();
    const hints = new Set<(text: string) => void>();
    const label = (mode: Mode) => i18n.text('heartbeat.' + (mode === 'heartbeat' ? 'name' : mode));
    function register() {
        command = registries.commands.register({
            id: 'playback-mode', label: { en: i18n.text('heartbeat.cycle') },
            keywords: ['heartbeat', 'shuffle', 'repeat', 'playback mode'], run: cycle,
        });
        button = registries.progressButtons.register({
            id: 'playback-mode', slot: 'progress.leading',
            mount(container, ctx) {
                const doc = container.ownerDocument;
                const el = doc.createElement('button');
                el.type = 'button';
                const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
                svg.setAttribute('viewBox', '0 0 24 24');
                svg.setAttribute('aria-hidden', 'true');
                const line = doc.createElementNS('http://www.w3.org/2000/svg', 'path');
                svg.append(line);
                // A manual popover stays inside this shadow tree and doesn't take focus.
                // Its single label changes in place, even when the user clicks quickly.
                const hint = doc.createElement('div');
                hint.popover = 'manual';
                hint.setAttribute('role', 'status');
                let timer: ReturnType<typeof setTimeout> | undefined;
                const flash = (text: string) => {
                    hint.textContent = text;
                    if (!hint.isConnected) return;
                    if (!hint.matches(':popover-open')) hint.showPopover();
                    clearTimeout(timer);
                    timer = setTimeout(() => hint.hidePopover(), 1250);
                };
                const style = doc.createElement('style');
                style.textContent = `
                    button { display:grid; place-items:center; position:relative; width:29px; height:26px;
                        border:0; padding:0; border-radius:50%; background:none; cursor:pointer; touch-action:manipulation }
                    svg { width:19px; height:19px; fill:none; stroke:currentColor; stroke-width:1.9;
                        stroke-linecap:round; stroke-linejoin:round; pointer-events:none }
                    button[data-mode=heartbeat] { background:color-mix(in srgb,currentColor 14%,transparent) }
                    button:hover { background:color-mix(in srgb,currentColor 21%,transparent) }
                    button:focus-visible { outline:1px solid currentColor; outline-offset:1px }
                    button:active svg { transform:scale(.86) }
                    [popover] { position:fixed; inset:clamp(52px,7vh,88px) auto auto 50%; transform:translateX(-50%);
                        margin:0; padding:10px 20px; border:1px solid #ffffff18; border-radius:999px;
                        color:#fff; background:#17171bee; box-shadow:0 4px 18px #0002; pointer-events:none;
                        font:500 14px/20px system-ui,sans-serif; white-space:nowrap; user-select:none }
                    @media (max-width:940px) {
                        [popover] { top:auto; bottom:min(228px,45vh) }
                    }
                    @media (prefers-reduced-motion:no-preference) {
                        [popover]:popover-open { animation:show .14s ease-out }
                        @keyframes show { from { opacity:0; translate:0 -4px } }
                        button[aria-busy=true] svg { animation:pulse .75s ease-in-out infinite alternate }
                        @keyframes pulse { to {opacity:.56; transform:scale(.87)} }
                    }`;
                el.append(svg);
                const paint = () => {
                    if (!current) return;
                    el.dataset.mode = current;
                    el.style.color = ctx.getColors().fill;
                    line.setAttribute('d', paths[current]);
                    el.setAttribute('aria-busy', String(pending));
                    el.setAttribute('aria-label', i18n.text('heartbeat.modeHint', {
                        current: label(current), next: label(nextMode[current]),
                    }));
                    el.title = el.getAttribute('aria-label')!;
                };
                el.onclick = e => { e.stopPropagation(); void cycle(); };
                el.onkeydown = e => {
                    if (e.key === ' ' || e.key === 'Enter') e.stopPropagation();
                };
                views.add(paint);
                ctx.onChange(paint);
                paint();
                container.append(style, el, hint);
                if (typeof hint.showPopover === 'function') hints.add(flash);
                return () => {
                    clearTimeout(timer);
                    views.delete(paint);
                    hints.delete(flash);
                    style.remove();
                    hint.remove();
                    el.remove();
                };
            },
        });
    }
    function draw(mode?: Mode, loading = false) {
        if (current === mode && pending === loading) return;
        current = mode;
        pending = loading;
        if (!mode) {
            button?.unregister();
            command?.unregister();
            button = command = undefined;
        } else if (!button) register();
        else views.forEach(paint => paint());
    }
    function announce(mode: Mode) {
        const text = label(mode);
        const hint = hints.values().next().value;
        if (hint) {
            try { hint(text); return; } catch { /* The host just removed this mount. */ }
        }
        folium.ui.toast(text, { durationMs: 1200 });
    }
    return { draw, announce };
}
