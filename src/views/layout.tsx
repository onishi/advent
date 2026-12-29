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
          <link rel="stylesheet" href="/assets/site.css" />
          <link rel="icon" type="image/png" sizes="32x32" href="/assets/favicon-32.png" />
          <link rel="icon" type="image/png" sizes="512x512" href="/assets/favicon-512.png" />
          <link rel="apple-touch-icon" sizes="180x180" href="/assets/apple-touch-icon.png" />
        </head>
        <body class={props.admin ? "admin-theme" : "public-theme"}>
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
                    <a href="/2026">2026</a>
                    <a href="/2025">2025</a>
                    <a href="/archive">過去</a>
                  </>
                )}
              </nav>
            </div>
          </header>
          <main class="wrap">{props.children}</main>
          <footer class="site">
            <div class="wrap">
              {props.admin ? "毎年12月1日〜25日" : "毎年12月"}に書いたブログ記事。ブックマーク数ははてなブックマークの記録時点の値です。
            </div>
          </footer>
        </body>
      </html>
    </>
  );
}
