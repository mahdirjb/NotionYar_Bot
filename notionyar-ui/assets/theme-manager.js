(() => {
  const palettes = ["midnight", "slate", "signal", "citrus", "editorial", "pulse"];
  const isColor = value => typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value);
  function contrast(hex) {
    const light = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
      .map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4);
    return light[0] * .2126 + light[1] * .7152 + light[2] * .0722 > .179 ? "#000" : "#fff";
  }

  function mount(root, { key, tab = "" }) {
    if (!root || !key) throw new Error("Specify the root and a project storage key");
    const system = matchMedia("(prefers-color-scheme: dark)");
    let saved;
    try { saved = JSON.parse(localStorage.getItem(key)); } catch { saved = null; }
    const state = {
      palette: palettes.includes(saved?.palette) ? saved.palette : "midnight",
      mode: ["dark", "light", "system"].includes(saved?.mode) ? saved.mode : "dark",
      scale: Number.isFinite(saved?.scale) ? Math.max(.85, Math.min(1.5, saved.scale)) : 1,
      colors: Object.create(null)
    };
    for (const [id, color] of Object.entries(saved?.colors || {})) {
      if (isColor(color)) state.colors[id] = color;
    }
    root.classList.add("ny");
    function render() {
      root.dataset.nyPalette = state.palette;
      root.dataset.nyTheme = state.mode === "system" ? (system.matches ? "dark" : "light") : state.mode;
      root.style.setProperty("--ny-scale", state.scale);
      const color = state.colors[tab] || state.colors[""];
      if (color) {
        root.style.setProperty("--ny-custom", color);
        root.style.setProperty("--ny-contrast", contrast(color));
      } else {
        root.style.removeProperty("--ny-custom");
        root.style.removeProperty("--ny-contrast");
      }
    }
    function persist() {
      render();
      try { localStorage.setItem(key, JSON.stringify(state)); return true; }
      catch { return false; }
    }
    system.addEventListener("change", render);
    render();
    return {
      read: () => ({ ...state, colors: { ...state.colors }, tab }),
      activate(id) { tab = id; render(); },
      update({ palette, mode, scale }) {
        if (palettes.includes(palette)) state.palette = palette;
        if (["light", "dark", "system"].includes(mode)) state.mode = mode;
        if (Number.isFinite(scale)) state.scale = Math.max(.85, Math.min(1.5, scale));
        return persist();
      },
      accent(id, color) {
        if (color === "") delete state.colors[id];
        else if (isColor(color)) state.colors[id] = color;
        else throw new TypeError("Expected #RRGGBB or an empty string");
        return persist();
      },
      destroy() { system.removeEventListener("change", render); }
    };
  }
  window.NotionYarUI = { mount, palettes: Object.freeze(palettes) };
})();