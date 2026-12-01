import type { Child } from "hono/jsx";
import { raw } from "hono/html";

export const SERVICE_NAME = "onishi advent calendar";

export interface Seo {
  title: string;
  description?: string;
  canonical?: string;
  image?: string | null;
  noindex?: boolean;
}

const CSS = `
:root{
  color-scheme: light dark;
  --bg:#faf8f5; --surface:#ffffff; --surface-2:#f1ede6; --text:#1f1d1a; --muted:#6b655c; --line:#e2ddd4;
  --accent:#9b2c2c; --accent-ink:#ffffff; --link:#1d5c8f; --focus:#c2410c;
  --heat-1:#e3efe6; --heat-2:#c3dfcb; --heat-3:#94c6a3; --heat-4:#5c9f73; --heat-5:#2f6b45;
  --heat-ink-strong:#ffffff;
}
@media (prefers-color-scheme: dark){
  :root{
    --bg:#15171a; --surface:#1d2024; --surface-2:#262a2f; --text:#ece8e1; --muted:#a59f95; --line:#33373d;
    --accent:#e07a6a; --accent-ink:#15171a; --link:#8cc4f0; --focus:#fb923c;
    --heat-1:#1f3326; --heat-2:#264a32; --heat-3:#2f6640; --heat-4:#3d8a55; --heat-5:#5fb87b;
    --heat-ink-strong:#0d1410;
  }
}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--bg);color:var(--text);font:16px/1.7 system-ui,-apple-system,"Hiragino Sans","Noto Sans JP",sans-serif}
a{color:var(--link)}
a:focus-visible,button:focus-visible,input:focus-visible,select:focus-visible,textarea:focus-visible,summary:focus-visible{outline:3px solid var(--focus);outline-offset:2px}
.wrap{max-width:960px;margin:0 auto;padding:0 16px}
header.site{border-bottom:1px solid var(--line);padding:12px 0}
header.site .wrap{display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap}
header.site a.brand{color:var(--text);text-decoration:none;font-weight:600;letter-spacing:.02em}
header.site nav a{color:var(--muted);font-size:14px;margin-left:12px}
main{padding:24px 0 48px}
footer.site{border-top:1px solid var(--line);padding:16px 0 32px;color:var(--muted);font-size:13px}
.hero{margin:8px 0 20px}
.hero .year{font-size:clamp(40px,10vw,72px);font-weight:700;line-height:1;letter-spacing:-.02em}
.hero .year .star{color:var(--accent);font-size:.5em;vertical-align:.6em;margin-left:.15em}
.hero h1{margin:6px 0 0;font-size:clamp(18px,4vw,24px);font-weight:600}
.hero .note{color:var(--muted);font-size:14px;margin:6px 0 0}
.stats{display:flex;flex-wrap:wrap;align-items:baseline;gap:8px 20px;margin:16px 0;font-size:14px;color:var(--muted)}
.stats b{color:var(--text);font-size:18px;margin-right:2px}
.progress{height:8px;background:var(--surface-2);border-radius:999px;overflow:hidden;margin:4px 0 20px}
.progress span{display:block;height:100%;background:var(--accent);border-radius:999px}
.badge{display:inline-block;font-size:12px;font-weight:700;padding:1px 8px;border-radius:999px;background:var(--accent);color:var(--accent-ink);vertical-align:middle}
.view-switch{display:flex;flex-wrap:wrap;gap:8px;margin-bottom:12px}
.view-switch a{padding:6px 12px;border:1px solid var(--line);border-radius:8px;color:var(--text);font-size:14px;text-decoration:none}
.view-switch a[aria-current]{border-color:var(--accent);background:var(--accent);color:var(--accent-ink);font-weight:700}
.grid{display:grid;grid-template-columns:repeat(5,1fr);gap:6px;list-style:none;padding:0;margin:0}
.cell{position:relative;aspect-ratio:1/1;border-radius:10px;border:1px solid var(--line);background:var(--surface);overflow:hidden}
.cell > a,.cell > div{display:flex;flex-direction:column;height:100%;padding:6px 7px;color:inherit;text-decoration:none}
.cell .d{font-weight:700;font-size:15px;line-height:1.1}
.cell .t{font-size:12px;line-height:1.35;margin-top:4px;overflow:hidden;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical}
.cell .c{margin-top:auto;font-size:12px;font-variant-numeric:tabular-nums;font-weight:600;white-space:nowrap}
.cell .w{font-size:11px;color:var(--muted);font-variant-numeric:tabular-nums;white-space:nowrap}
.cell .s{margin-top:auto;font-size:11px;color:var(--muted)}
.cell.future{background:transparent;border-style:dashed;color:var(--muted)}
.cell.missed{background:var(--surface-2);color:var(--muted)}
.cell.today{border:2px solid var(--accent)}
.cell.today .d::after{content:"今日";font-size:10px;font-weight:700;margin-left:4px;padding:0 5px;border-radius:999px;background:var(--accent);color:var(--accent-ink);vertical-align:2px}
.cell.filled a:hover{filter:brightness(.97)}
.heat-0{background:var(--surface)} .heat-1{background:var(--heat-1)} .heat-2{background:var(--heat-2)}
.heat-3{background:var(--heat-3)} .heat-4{background:var(--heat-4);color:var(--heat-ink-strong)} .heat-5{background:var(--heat-5);color:var(--heat-ink-strong)}
.heat-u{background:var(--surface)}
@media (max-width:599px){.cell .t{display:none}}
@media (max-width:479px){.grid{grid-template-columns:repeat(3,minmax(0,1fr))}.cell .c{font-size:11px}.cell a:has(.w) .t{-webkit-line-clamp:2}}
@media (min-width:600px){.grid{gap:10px}.cell > a,.cell > div{padding:10px}.cell .d{font-size:18px}.cell{aspect-ratio:5/4}}
.legend{display:flex;align-items:center;gap:4px;font-size:12px;color:var(--muted);margin:10px 0 0;flex-wrap:wrap}
.legend i{display:inline-block;width:14px;height:14px;border-radius:3px;border:1px solid var(--line)}
h2{font-size:20px;margin:40px 0 12px}
.cards{list-style:none;padding:0;margin:0;display:grid;gap:12px}
.card{display:grid;grid-template-columns:96px 1fr;background:var(--surface);border:1px solid var(--line);border-radius:12px;overflow:hidden}
.thumb{aspect-ratio:1/1;background:var(--surface-2);overflow:hidden}
@media (min-width:600px){.card{grid-template-columns:200px 1fr}.card .thumb{aspect-ratio:1.91/1}}
.article-hero .thumb{aspect-ratio:1.91/1}
.thumb img{width:100%;height:100%;object-fit:cover;display:block}
.thumb.empty{display:flex;align-items:center;justify-content:center;color:var(--muted);font-weight:700;font-size:28px}
.card .body{padding:12px 14px}
.card .meta{font-size:13px;color:var(--muted);display:flex;gap:12px;flex-wrap:wrap}
.card h3{margin:2px 0 4px;font-size:17px;line-height:1.45}
.card h3 a{color:var(--text);text-decoration:none}
.card h3 a:hover{text-decoration:underline}
.card p{margin:0;font-size:14px;color:var(--muted);overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}
.rank{padding-left:1.6em;margin:0}
.rank li{margin:6px 0}
.muted{color:var(--muted)}
.small{font-size:13px}
.daynav{display:flex;justify-content:space-between;gap:8px;margin:24px 0;font-size:14px}
.article-hero{background:var(--surface);border:1px solid var(--line);border-radius:12px;overflow:hidden}
.article-hero .body{padding:16px}
.article-hero h1{font-size:clamp(20px,5vw,28px);line-height:1.4;margin:4px 0 8px}
.btn{display:inline-block;padding:8px 14px;border-radius:8px;border:1px solid var(--line);background:var(--surface);color:var(--text);font:inherit;font-size:14px;cursor:pointer;text-decoration:none}
.btn.primary{background:var(--accent);border-color:var(--accent);color:var(--accent-ink);font-weight:600}
.btn.danger{border-color:#b91c1c;color:#b91c1c}
.kv{display:grid;grid-template-columns:max-content 1fr;gap:4px 16px;font-size:14px;margin:16px 0}
.kv dt{color:var(--muted)}
.kv dd{margin:0}
.chart{width:100%;height:auto;display:block;margin-top:8px}
.chart text{fill:var(--muted);font-size:11px}
.chart .axis{stroke:var(--line)}
.chart .line{stroke:var(--accent);fill:none;stroke-width:2}
.chart .pt{fill:var(--accent)}
.chart .star .line{stroke:var(--link);stroke-dasharray:6 3}
.chart .star .pt{fill:var(--link)}
.chart .bookmark text,.chart-legend .bookmark{fill:var(--accent);color:var(--accent)}
.chart .star text,.chart-legend .star{fill:var(--link);color:var(--link)}
.chart-legend{display:flex;flex-wrap:wrap;gap:4px 16px;margin:0;padding:0;list-style:none;font-size:14px}
table{border-collapse:collapse;width:100%;font-size:14px}
th,td{border-bottom:1px solid var(--line);padding:6px 8px;text-align:left;vertical-align:top}
th{color:var(--muted);font-weight:600;white-space:nowrap}
td.num,th.num{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
td.num .small{white-space:normal}
.table-scroll{overflow-x:auto}
form.stack{display:grid;gap:12px;max-width:640px}
label{display:grid;gap:4px;font-size:14px}
input[type=text],input[type=url],input[type=number],select,textarea{font:inherit;padding:8px 10px;border-radius:8px;border:1px solid var(--line);background:var(--surface);color:var(--text);width:100%}
.row{display:flex;gap:8px;flex-wrap:wrap;align-items:end}
.row > *{flex:1 1 auto}
.row > .shrink{flex:0 0 auto}
.flash{padding:10px 14px;border-radius:8px;margin:0 0 16px;border:1px solid var(--line);background:var(--surface-2)}
.flash.error{border-color:#b91c1c}
.panel{background:var(--surface);border:1px solid var(--line);border-radius:12px;padding:16px;margin:0 0 24px}
.err{color:#b91c1c}
@media (prefers-color-scheme: dark){.err{color:#fca5a5}.btn.danger{color:#fca5a5;border-color:#fca5a5}.flash.error{border-color:#fca5a5}}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
`;

export function Layout(props: { seo: Seo; children: Child; admin?: boolean }) {
  const { seo } = props;
  return (
    <>
      {raw("<!doctype html>")}
      <html lang="ja">
        <head>
          <meta charset="utf-8" />
          <meta name="viewport" content="width=device-width,initial-scale=1" />
          <title>{seo.title}</title>
          {seo.description && <meta name="description" content={seo.description} />}
          {seo.noindex && <meta name="robots" content="noindex,nofollow" />}
          {seo.canonical && <link rel="canonical" href={seo.canonical} />}
          {!seo.noindex && (
            <>
              <meta property="og:type" content="website" />
              <meta property="og:site_name" content={SERVICE_NAME} />
              <meta property="og:title" content={seo.title} />
              {seo.description && <meta property="og:description" content={seo.description} />}
              {seo.canonical && <meta property="og:url" content={seo.canonical} />}
              {seo.image && <meta property="og:image" content={seo.image} />}
              <meta name="twitter:card" content={seo.image ? "summary_large_image" : "summary"} />
            </>
          )}
          <style>{raw(CSS)}</style>
        </head>
        <body>
          <header class="site">
            <div class="wrap">
              <a class="brand" href={props.admin ? "/admin" : "/"}>
                {SERVICE_NAME}
                {props.admin && " / 管理"}
              </a>
              <nav>
                {props.admin ? (
                  <a href="/">公開画面</a>
                ) : (
                  <>
                    <a href="/2025">2025</a>
                    <a href="/archive">過去のカレンダー</a>
                  </>
                )}
              </nav>
            </div>
          </header>
          <main class="wrap">{props.children}</main>
          <footer class="site">
            <div class="wrap">
              毎年12月1日〜25日に書いたブログ記事。ブックマーク数ははてなブックマークの記録時点の値です。
            </div>
          </footer>
        </body>
      </html>
    </>
  );
}
