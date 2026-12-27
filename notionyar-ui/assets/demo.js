const find = selector => document.querySelector(selector);
const theme = NotionYarUI.mount(document.body, { key: "ny.demo.v1", tab: "films" });
const labels = ["شب آبی", "نیلی", "سیگنال", "مرکبات", "ادیتوریال", "پالس"];
const pages = { films: ["خانهٔ دوست کجاست؟", "رنگ خدا", "بچه‌های آسمان"], series: ["قصه‌های مجید", "خانهٔ سبز"] };
const saved = new Set(["رنگ خدا"]);
const picker = find(".ny-picker");
const scope = find("#scope");
function feedback(ok) {
  find("#message").textContent = ok ? "" : "تنظیمات فقط تا پایان این صفحه فعال است.";
}
function library() {
  const tab = theme.read().tab;
  const query = find("#search").value.trim();
  const list = (pages[tab] || [...saved]).filter(name => name.includes(query));
  find("#items").replaceChildren();
  for (const name of list) {
    const row = document.createElement("div");
    row.className = "ny-row ny-item";
    row.innerHTML = '<strong class="ny-grow"></strong><button class="ny-button"></button>';
    row.firstElementChild.textContent = name;
    const button = row.lastElementChild;
    button.textContent = saved.has(name) ? "حذف از ذخیره‌ها" : "ذخیره";
    button.onclick = () => {
      if (saved.has(name)) saved.delete(name);
      else saved.add(name);
      library();
    };
    find("#items").append(row);
  }
  if (!list.length) find("#items").textContent = "موردی برای نمایش نیست.";
}
for (const button of document.querySelectorAll("[data-page]")) {
  scope.add(new Option(button.textContent, button.dataset.page));
  button.onclick = () => {
    find("[aria-current]")?.removeAttribute("aria-current");
    button.setAttribute("aria-current", "page");
    theme.activate(button.dataset.page);
    find("#heading").textContent = button.textContent;
    find("#search").value = "";
    library();
  };
}
find("[data-page]").click();
find("#search").oninput = library;
function refresh() {
  const state = theme.read();
  find("#palette").textContent = labels[NotionYarUI.palettes.indexOf(state.palette)];
  find("#scale").value = state.scale;
  for (const button of document.querySelectorAll("[data-mode], [data-palette]")) {
    const key = button.dataset.mode ? "mode" : "palette";
    button.setAttribute("aria-pressed", String(button.dataset[key] === state[key]));
  }
}
NotionYarUI.palettes.forEach((palette, i) => {
  const option = document.createElement("button");
  option.className = "ny-button";
  option.textContent = labels[i];
  option.dataset.palette = palette;
  option.onclick = () => {
    feedback(theme.update({ palette }));
    picker.open = false;
    find("summary").focus();
    refresh();
  };
  find(".ny-menu").append(option);
});
picker.ontoggle = () => {
  if (!picker.open) return;
  const rect = find("summary").getBoundingClientRect();
  picker.toggleAttribute("data-above", innerHeight - rect.bottom < Math.min(270, rect.top));
};
document.addEventListener("click", event => { if (!picker.contains(event.target)) picker.open = false; });
picker.onkeydown = event => { if (event.key === "Escape") { picker.open = false; find("summary").focus(); } };
for (const button of document.querySelectorAll("[data-mode]")) {
  button.onclick = () => { feedback(theme.update({ mode: button.dataset.mode })); refresh(); };
}
find("#scale").oninput = event => feedback(theme.update({ scale: Number(event.target.value) }));
scope.onchange = () => {
  const { colors } = theme.read();
  const base = getComputedStyle(document.body).getPropertyValue("--ny-button-color").trim();
  find("#color").value = colors[scope.value] || colors[""] || base;
};
find("#settings").onclick = () => {
  scope.value = theme.read().tab;
  scope.onchange();
  find("dialog").showModal();
};
find("form").onsubmit = event => {
  const action = event.submitter?.value;
  if (action === "save" || action === "reset") feedback(theme.accent(scope.value, action === "reset" ? "" : find("#color").value));
};
refresh();
lucide.createIcons();