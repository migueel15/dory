import tsParser from "@typescript-eslint/parser";

function isPhosphorSource(node) {
  return node?.type === "Literal" && node.value === "@phosphor-icons/react";
}

function exprReferencesPhosphor(node, directNames, namespaceNames) {
  if (!node) return false;
  if (node.type === "Identifier") return directNames.has(node.name);
  if (node.type === "MemberExpression") {
    if (node.object.type === "Identifier" && namespaceNames.has(node.object.name)) return true;
    if (
      node.object.type === "CallExpression" &&
      node.object.callee.type === "Identifier" &&
      node.object.callee.name === "usePhosphor"
    ) {
      return true;
    }
    if (node.object.type === "ChainExpression") {
      return exprReferencesPhosphor(node.object.expression, directNames, namespaceNames);
    }
  }
  if (node.type === "ChainExpression") {
    return exprReferencesPhosphor(node.expression, directNames, namespaceNames);
  }
  if (node.type === "ConditionalExpression") {
    return (
      exprReferencesPhosphor(node.consequent, directNames, namespaceNames) ||
      exprReferencesPhosphor(node.alternate, directNames, namespaceNames)
    );
  }
  if (node.type === "LogicalExpression") {
    return (
      exprReferencesPhosphor(node.left, directNames, namespaceNames) ||
      exprReferencesPhosphor(node.right, directNames, namespaceNames)
    );
  }
  return false;
}

const noDirectPhosphorIcon = {
  meta: {
    type: "problem",
    docs: {
      description: "Require rendering @phosphor-icons/react icons through <Icon icon={...} />.",
    },
    schema: [],
    messages: {
      direct: "Render '{{name}}' through <Icon icon={{{name}}} /> instead of using it directly.",
      context: "Do not use IconContext.Provider; configure icon weights through <Icon>.",
    },
  },
  create(context) {
    const directNames = new Set();
    const namespaceNames = new Set();
    const derivedNames = new Set();

    return {
      ImportDeclaration(node) {
        if (!isPhosphorSource(node.source) || node.importKind === "type") return;
        for (const spec of node.specifiers) {
          if (spec.importKind === "type") continue;
          if (spec.type === "ImportSpecifier") {
            if (spec.imported.name === "IconContext") {
              context.report({ node: spec, messageId: "context" });
              continue;
            }
            directNames.add(spec.local.name);
          } else if (spec.type === "ImportNamespaceSpecifier") {
            namespaceNames.add(spec.local.name);
          }
        }
      },

      VariableDeclarator(node) {
        if (node.id.type !== "Identifier" || !node.init) return;
        if (exprReferencesPhosphor(node.init, directNames, namespaceNames)) {
          derivedNames.add(node.id.name);
        }
      },

      JSXOpeningElement(node) {
        const name = node.name;
        if (name.type === "JSXIdentifier") {
          if (directNames.has(name.name) || derivedNames.has(name.name)) {
            context.report({ node: name, messageId: "direct", data: { name: name.name } });
          }
        } else if (name.type === "JSXMemberExpression") {
          if (name.object.type === "JSXIdentifier" && namespaceNames.has(name.object.name)) {
            context.report({
              node: name,
              messageId: "direct",
              data: { name: `${name.object.name}.${name.property.name}` },
            });
          }
        }
      },

      CallExpression(node) {
        const isCreateElement =
          (node.callee.type === "Identifier" && node.callee.name === "createElement") ||
          (node.callee.type === "MemberExpression" &&
            node.callee.property.type === "Identifier" &&
            node.callee.property.name === "createElement");
        if (!isCreateElement || node.arguments.length === 0) return;
        const first = node.arguments[0];
        if (first.type === "Identifier" && (directNames.has(first.name) || derivedNames.has(first.name))) {
          context.report({ node: first, messageId: "direct", data: { name: first.name } });
        }
      },
    };
  },
};

export default [
  {
    files: ["src/**/*.{ts,tsx}"],
    ignores: ["src/components/icon.tsx"],
    linterOptions: {
      noInlineConfig: true,
    },
    languageOptions: {
      parser: tsParser,
      parserOptions: {
        ecmaVersion: "latest",
        sourceType: "module",
        ecmaFeatures: { jsx: true },
      },
    },
    plugins: {
      dory: {
        rules: {
          "no-direct-phosphor-icon": noDirectPhosphorIcon,
        },
      },
    },
    rules: {
      "dory/no-direct-phosphor-icon": "error",
    },
  },
];
