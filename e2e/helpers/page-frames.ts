export const embeddedPage = {
  html: '<main data-vid="main0001">Frame host</main>',
  js: `const child = document.createElement("iframe");
child.style.cssText = "position:fixed;inset:0;width:100%;height:100%;border:0";
addEventListener("securitypolicyviolation", (event) => {
  if (event.effectiveDirective === "frame-src") child.dataset.blocked = "yes";
});
const html = '<body style="background:#00ff00">Emerald guest document</body>';
child.src = URL.createObjectURL(new Blob([html], { type: "text/html" }));
document.body.append(child);`,
};
