import js from "@eslint/js";
import tseslint from "typescript-eslint";
import reactHooks from "eslint-plugin-react-hooks";
import reactRefresh from "eslint-plugin-react-refresh";

export default tseslint.config(
  { ignores: ["dist", "src-tauri", "node_modules"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["**/*.{ts,tsx}"],
    plugins: {
      "react-hooks": reactHooks,
      "react-refresh": reactRefresh,
    },
    rules: {
      ...reactHooks.configs.recommended.rules,
      "react-refresh/only-export-components": [
        "warn",
        { allowConstantExport: true },
      ],
    },
  },
  {
    // 统一走 src/api 封装；测试需要直接 mock invoke，故豁免。
    files: ["src/**/*.{ts,tsx}"],
    ignores: ["src/api/**", "src/test/**", "**/*.test.*"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [
            {
              name: "@tauri-apps/api/core",
              message: "统一走 src/api 封装；测试请在 src/test 或 *.test.* 中直接 mock",
            },
          ],
        },
      ],
    },
  },
  {
    // P5 起为 error：产品代码不得出现中文字面量；测试/catalog 仍豁免。
    files: ["src/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector:
            "Literal[value=/[\\u3000-\\u303f\\u4e00-\\u9fff\\uff00-\\uffef]/]",
          message: "界面文案必须走 i18n；中文只允许出现在注释/测试/i18n catalog",
        },
        {
          selector:
            "TemplateElement[value.raw=/[\\u3000-\\u303f\\u4e00-\\u9fff\\uff00-\\uffef]/]",
          message: "界面文案必须走 i18n；不要用中文模板字符串",
        },
        {
          selector:
            "JSXText[value=/[\\u3000-\\u303f\\u4e00-\\u9fff\\uff00-\\uffef]/]",
          message: "JSX 中文文本必须走 i18n",
        },
      ],
    },
  },
  {
    files: ["src/i18n/**", "src/test/**", "**/*.test.*"],
    rules: {
      "no-restricted-syntax": "off",
    },
  },
);
