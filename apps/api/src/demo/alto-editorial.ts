import { slugBase } from "@virta/schema";
import type { ProductBoard, ScreenSpec } from "./alto-products";

function letter(
  name: string,
  date: string,
  heading: string,
  body: string,
  next: string,
  label: string,
): ScreenSpec {
  return {
    name,
    html: `<main><table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tbody>
 <tr><td class="mast"><img width="40" alt="Alto" src="asset://@alto"> &nbsp; Alto Outdoors <span>${date}</span></td></tr>
 <tr><td><h1 data-vid="heading1">${heading}</h1>${body}<alto-button size="small" href="${slugBase(next)}.html" data-vid="next0001">${label}</alto-button></td></tr>
 <tr><td class="foot"><alto-footer kind="stack">Via San Linert 8 · Badia, Italy<span slot="contact">You’re receiving this at marta.rossi@example.com</span></alto-footer></td></tr>
 </tbody></table></main>`,
    links: [{ vid: "next0001", to: next, animation: "dissolve" }],
  };
}
export const newsletter: ProductBoard = {
  name: "Alto · Newsletter",
  kind: "email",
  devices: ["desktop", "mobile"],
  columns: 3,
  css: `main{max-width:640px;margin:26px auto;background:var(--surface);font-size:17px}
 td{padding:18px 5.5%}
 .mast{padding-top:32px;font-size:17px;font-weight:600}
 .mast img{vertical-align:middle}
 .mast span{float:right;font-size:14px;line-height:32px;color:var(--muted)}
 h1{font-size:40px;margin:8px 0 22px}
 p{margin:18px 0;line-height:1.55}
 .wide{width:100%;height:auto;max-height:218px;object-fit:cover}
 .foot{padding-bottom:26px;color:var(--muted)}
 .item{border-top:1px solid var(--line);padding:14px 0}
 .item b{display:block;color:var(--pine)}`,
  pages: [
    letter(
      "Monthly journal",
      "June 2027",
      "The first coffee at Fanes",
      `<img class="wide" width="100%" src="asset://@dolomites" alt="First light on the Dolomites"><p>At half past five, the hut kitchen is already warm. Lea pours coffee into two chipped cups and points out the first marmot of the season.</p><p>We’re back on the plateau this month. Your reservation includes a bed by the window and breakfast before the walk down.</p>`,
      "Booking confirmation",
      "Read your booking",
    ),
    {
      ...letter(
        "Booking confirmation",
        "3 May 2027",
        "Your beds are booked.",
        `<alto-badge>Paid · AL-0614</alto-badge><p>Dear Marta, we’ve reserved two places on Lea’s walk and two beds at Rifugio Fanes.</p><div class="item"><b>Monday, 14 June · 08:00</b>Pederü bus stop · Look for the green Alto pack.</div><div class="item"><b>Tuesday, 15 June · 10:30</b>Return to Pederü after breakfast.</div><div class="item"><b>€480 paid</b>Guided walk €290 · Half board €190</div><p>We’ve noted one vegetarian supper. See you in June!</p>`,
        "Pre-hike checklist",
        "What to pack",
      ),
      start: "Prepare for Fanes",
    },
    letter(
      "Pre-hike checklist",
      "12 June 2027",
      "Two sleeps to go",
      `<p>Marta, the hut provides blankets. Save room in your pack for a picnic by Lake Limo.</p><div class="item"><b>For the trail</b>Broken-in boots, a light rain shell, water and lunch.</div><div class="item"><b>For the dormitory</b>A sleeping bag liner, earplugs and a small towel.</div><div class="item"><b>For the bus</b>Bring your return ticket and booking number AL-0614.</div><p>Meet me at Pederü at 08:00 on Monday.<br>Lea Mair · Alto</p>`,
      "Monthly journal",
      "Read the June journal",
    ),
  ],
};

const brand =
  '<div class="row"><span class="brand"><img src="asset://@alto" alt="">Alto</span><span>Winter 2027 / 28</span></div>';
export const winter: ProductBoard = {
  name: "Alto · Winter campaign",
  devices: ["desktop", "mobile"],
  columns: 2,
  css: `main{min-height:100vh;display:grid;grid-template-columns:1.12fr 1fr}
 .hero{position:relative;isolation:isolate;display:flex;flex-direction:column;justify-content:space-between;padding:52px;color:white;background:var(--color-fjord)}
 .hero .brand img{filter:brightness(0) invert(1)}
 .hero>img,.hero:after{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;z-index:-2;filter:saturate(.38)}
 .hero:after{content:"";z-index:-1;background:linear-gradient(#10253588,transparent 36%,#102535cc)}
 h1{font-size:clamp(64px,7vw,96px);max-width:10ch}
 .hero p{margin-top:24px;max-width:36ch;font-size:20px}
 .offers{padding:64px 10%;align-content:center;gap:26px}
 .offers h2{font-size:46px}
 .offer{padding:18px 0;border-top:1px solid var(--line)}
 .offer h3{margin-bottom:6px}
 .offer:last-child{border-bottom:1px solid var(--line)}
 @media(max-width:800px){main{grid-template-columns:1fr}.hero{padding:26px 22px;min-height:390px}.hero p{font-size:17px;margin-top:12px}.offers{padding:30px 22px;gap:18px}.offers h2{font-size:35px}}`,
  pages: [
    {
      name: "Winter walks",
      start: "Join the winter list",
      html: `<main><section class="hero"><img data-vid="alpine01" src="asset://@dolomites" alt="Dolomite ridgeline">${brand}<div><h1 data-vid="heading1">The quiet season</h1><p>Follow fresh tracks across high meadows, then warm your hands around a bowl of barley soup.</p></div></section>
 <section class="offers stack"><h2>First walks of winter</h2><div><div class="offer row"><div><h3>Alpe di Siusi</h3><small>11 Dec · Snowshoe walk · 4 hours</small></div><alto-price amount="€115" size="small">each</alto-price></div><div class="offer row"><div><h3>Lago di Braies</h3><small>18 Dec · Forest walk · 3 hours</small></div><alto-price amount="€95" size="small">each</alto-price></div></div>
 <p>Get the full schedule on 1 October, a week before bookings open to everyone.</p><form class="stack" action="winter-list.html" data-vid="winter01"><label class="field">Email address<input required type="email" placeholder="walker@example.com"><span class="error">Enter a complete email address.</span></label><button class="submit">Send me the winter dates</button></form><small>One email with dates and prices. No deposit.</small></section></main>`,
      links: [{ vid: "winter01", trigger: "submit", to: "Winter list", animation: "smart" }],
    },
    {
      name: "Winter list",
      html: `<main><section class="hero"><img data-vid="alpine01" src="asset://@dolomites" alt="Dolomite ridgeline">${brand}<h1 data-vid="heading1">See you in the snow.</h1></section><section class="offers stack"><div><alto-badge>Winter list</alto-badge></div><h2>You’re on the list.</h2><p>Look out for Lea’s email on 1 October with December departure times and the first dates in January.</p><alto-link data-vid="backlink" href="winter-walks.html">Back to winter walks</alto-link></section></main>`,
      links: [{ vid: "backlink", to: { action: "back" }, animation: "slide-right" }],
    },
  ],
};
