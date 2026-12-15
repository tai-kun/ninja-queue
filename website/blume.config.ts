import { typeTableDetailsIds, routeByBrowserLanguage } from "@tai-kun/blume-integrations";
import { defineConfig } from "blume";
import { filesystem, githubReleases } from "blume/sources";

const PROJECT_NAME = "ninja-queue";
const GITHUB_REPO = "ninja-queue";
const GITHUB_OWNER = "tai-kun";

export default defineConfig({
  integrations: [typeTableDetailsIds(), routeByBrowserLanguage()],

  title: PROJECT_NAME,
  description:
    "並列数制御・優先度・キャンセル・タイムアウト・競合ポリシーを備えた、Node.js とブラウザー向けのアイソモーフィック TypeScript タスクキューライブラリ。",

  github: {
    dir: "website",
    repo: GITHUB_REPO,
    owner: GITHUB_OWNER,
  },

  content: {
    sources: [
      filesystem(),
      githubReleases({
        repo: GITHUB_REPO,
        owner: GITHUB_OWNER,
        prefix: "changelog",
      }),
    ],
  },
  deployment: {
    base: `/${GITHUB_REPO}`,
    site: `https://${GITHUB_OWNER}.github.io`,
  },

  i18n: {
    locales: [
      {
        code: "ja",
        label: "日本語",
      },
      {
        code: "en",
        label: "English",
      },
    ],
    defaultLocale: "ja",
  },
  navigation: {
    tabs: [
      {
        path: "/",
        label: {
          en: "Documents",
          ja: "ドキュメント",
        },
      },
      {
        path: "/changelog",
        label: {
          en: "Changelog",
          ja: "変更履歴",
        },
      },
    ],
  },
});
