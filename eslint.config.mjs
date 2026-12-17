// ═══════════════════════════════════════════════════════════════════
// ESLint 配置（flat config）—— 口径与 Echo 一致：只挡**错误**，不管**风格**
// 格式交给 Prettier（.prettierrc.json），ESLint 不碰格式。
// ═══════════════════════════════════════════════════════════════════
import tseslint from "typescript-eslint";
import pluginVue from "eslint-plugin-vue";
import globals from "globals";

export default tseslint.config(
  {
    ignores: [
      "dist/**",
      "node_modules/**",
      "src-tauri/**",
      "scripts/**",
      "**/*.d.ts",
    ],
  },

  ...tseslint.configs.recommended,
  ...pluginVue.configs["flat/essential"],

  {
    files: ["**/*.vue"],
    languageOptions: {
      parserOptions: {
        // <script setup lang="ts"> 里的 TS 交给 @typescript-eslint/parser
        parser: tseslint.parser,
        ecmaVersion: "latest",
        sourceType: "module",
      },
    },
  },

  {
    files: ["**/*.ts", "**/*.vue"],
    languageOptions: {
      globals: {
        ...globals.browser,
        // Tauri 注入的运行时标记（`utils/tauri.ts` 的 `inTauri()` 用它）
        __TAURI_INTERNALS__: "readonly",
      },
    },
    rules: {
      // 注释里大量出现全角标点与中英混排，`no-irregular-whitespace` 会误报
      "no-irregular-whitespace": "off",
      // 显式 `void promise` 是本仓库刻意的写法（表示"有意不 await"）
      "no-void": "off",
      // 下划线开头表示"参数占位、故意不用"
      "@typescript-eslint/no-unused-vars": [
        "error",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^_",
        },
      ],
      // 页面组件用业务名（`Main` / `Settings` / `Debug`），不强求多词
      "vue/multi-word-component-names": "off",
      "vue/no-ref-as-operand": "error",
      "vue/no-setup-props-reactivity-loss": "off",
    },
  },
);
