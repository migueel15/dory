import { useQueryClient } from "@tanstack/react-query";
import { useGithubAuth, useGithubLogout } from "../../api/queries/github";
import { qk } from "../../api/queries/keys";
import { Button, ErrorText, SettingGroup, SettingRow, StatusPill, Switch } from "../../components/ui";
import { GithubLogin } from "../github/github-login";
import { NodeDiff, useNodeSettings, type SectionProps } from "./settings-node";

const WATCH_ON_LINK = ["github", "watch_pulls_on_link"] as const;

const sources = {
  env: "Configurada con la variable DORY_GITHUB_TOKEN. Quítala y reinicia el nodo para cambiarla.",
  ui: "Conectada desde Dory. El token se guarda solo en este nodo.",
  gh: "Conectada mediante la CLI gh. El token se guarda solo en este nodo.",
  none: "Sin cuenta conectada. El token se guarda solo en este nodo.",
};

// GithubSettings shows which account this node uses for GitHub and links or
// unlinks it. The token never reaches the interface.
export function GithubSettings({ node }: SectionProps) {
  const qc = useQueryClient();
  const auth = useGithubAuth();
  const settings = useNodeSettings(node);
  const logout = useGithubLogout({
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: qk.githubAuth() });
      qc.invalidateQueries({ queryKey: qk.github() });
    },
  });
  const a = auth.data;

  return (
    <div className="space-y-6">
      <SettingGroup title="Cuenta">
        <SettingRow
          title="Estado"
          help={a ? sources[a.source] : auth.isPending ? "Comprobando…" : undefined}
        >
          {a && a.source !== "none" ? (
            <StatusPill tone="green">{a.login ? `@${a.login}` : "Conectado"}</StatusPill>
          ) : a?.source === "none" ? (
            <StatusPill tone="slate">Sin conectar</StatusPill>
          ) : null}
          {a?.source === "ui" && (
            <Button
              type="button"
              variant="danger"
              className="sm:h-8"
              onClick={() => logout.mutate()}
              disabled={logout.isPending}
            >
              {logout.isPending ? "Cerrando…" : "Cerrar sesión"}
            </Button>
          )}
        </SettingRow>
        {a && (a.source === "none" || a.source === "gh") && (
          <div className="px-4 py-3">
            <GithubLogin />
          </div>
        )}
      </SettingGroup>
      <SettingGroup title="Vigilancia de pull requests">
        <SettingRow
          title="Vigilar las PR al vincularlas"
          help="Al vincular una PR a un hilo, activa la vigilancia de CI, revisiones, comentarios y cierre o merge."
          inline
        >
          <NodeDiff settings={settings} field={WATCH_ON_LINK} />
          <Switch
            label="Vigilar las PR al vincularlas"
            checked={!!settings.get(WATCH_ON_LINK)}
            disabled={!settings.loaded}
            onChange={(v) => settings.setPath(WATCH_ON_LINK, v)}
          />
        </SettingRow>
      </SettingGroup>
      <ErrorText error={auth.error ?? logout.error ?? settings.error} />
    </div>
  );
}
