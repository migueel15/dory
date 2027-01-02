// What the settings have, apart from the settings themselves: the command palette
// searches it without loading any section.
import type { ComponentType } from "react";
import { Bell, Brain, Broom, Browser, ChatsCircle, Cpu, FlowArrow, FolderSimple, GitBranch, GitFork, GithubLogo, HardDrives, Image, Keyboard, Lightbulb, Lightning, Microphone, PaintBrush, Plugs, ShareNetwork, SquaresFour, TextAa, type IconProps } from "@phosphor-icons/react";
import { commands } from "../../components/shortcuts";

// perNode: false hides the node selector (device-local or global sections).
export type SettingsSection = { id: string; label: string; icon: ComponentType<IconProps>; perNode?: false };

// SETTINGS are the titled blocks of the side bar, in order. To add a section, add
// a line here and its component in settings-modal.tsx.
export const SETTINGS: { title: string; sections: SettingsSection[] }[] = [
  { title: "General", sections: [
    { id: "appearance", label: "Apariencia", icon: PaintBrush, perNode: false },
    { id: "shortcuts", label: "Atajos", icon: Keyboard },
    { id: "dictation", label: "Dictado", icon: Microphone },
    { id: "notices", label: "Avisos", icon: Bell, perNode: false },
    { id: "browser", label: "Navegador", icon: Browser },
    { id: "connections", label: "Conexiones", icon: HardDrives, perNode: false },
    { id: "relay", label: "Relay", icon: ShareNetwork, perNode: false },
    { id: "maintenance", label: "Mantenimiento", icon: Broom },
  ] },
  { title: "Agentes", sections: [
    { id: "providers", label: "Proveedores", icon: Cpu },
    { id: "images", label: "Imágenes", icon: Image },
    { id: "threads", label: "Hilos", icon: ChatsCircle },
    { id: "automations", label: "Automatizaciones", icon: FlowArrow, perNode: false },
    { id: "skills", label: "Skills", icon: Lightning },
    { id: "instructions", label: "Instrucciones", icon: TextAa, perNode: false },
    { id: "connectors", label: "Conectores", icon: Plugs },
    { id: "memories", label: "Memorias", icon: Brain, perNode: false },
  ] },
  { title: "Código", sections: [
    { id: "projects", label: "Proyectos", icon: FolderSimple },
    { id: "source-control", label: "Control de versiones", icon: GitBranch },
    { id: "worktrees", label: "Worktrees", icon: GitFork },
    { id: "github", label: "GitHub", icon: GithubLogo },
  ] },
  { title: "Tareas", sections: [
    { id: "tasks", label: "Tareas", icon: SquaresFour },
    { id: "ideas", label: "Ideas", icon: Lightbulb },
  ] },
];

// OPTIONS are the searchable titles inside each section, as they read on
// screen, so the search box can open the section and point at the option.
// Keep them in sync when a section adds or renames an option.
export const SETTINGS_OPTIONS: Record<string, string[]> = {
  appearance: ["Tema", "Claro", "Oscuro", "Sistema", "Escala de la interfaz", "Zoom", "Fuente de la interfaz", "Fuente de la terminal", "Tipografía", "Tamaño de fuente"],
  browser: ["Permitir que los agentes usen el navegador", "Herramientas del navegador", "Abrir enlaces en", "Navegador integrado", "Navegador del sistema", "Motor de búsqueda", "Buscador", "Google", "DuckDuckGo", "Bloquear el túnel del navegador", "Importar sesiones desde", "Importar ahora", "Importar al iniciar Dory", "Cookies", "Zen", "Firefox", "Chrome"],
  shortcuts: commands.map((c) => c.label),
  dictation: ["Dictado", "Modelos de dictado", "Vista previa en directo", "Transcribe al terminar", "Descargar modelo"],
  notices: ["Avisos", "Notificaciones push", "Siempre push", "Solo en la app", "Automático", "Desactivado"],
  connections: ["Conexiones", "Entornos", "Añadir conexión", "En tu red", "Mostrar código", "Conectar por dirección", "Actualizar todo", "Buscar actualizaciones", "Desactivar", "Eliminar", "Móviles"],
  relay: ["Relay", "Crear relay", "Cloudflare", "Webhooks", "Nuevo webhook", "Conectar repositorio de GitHub", "Historial de entregas", "Nodos vinculados", "Límites"],
  maintenance: ["Papelera", "Vaciar papelera", "Días en la papelera antes de eliminar", "Base de datos (dory.db)", "Adjuntos de hilos", "Modelos de dictado", "Worktrees", "Disco libre"],
  providers: ["Cuentas", "Añadir cuenta", "Nombre visible", "Carpeta de configuración", "Iniciar sesión", "Claude Code", "Codex", "OpenCode"],
  images: ["Generación de imágenes", "Proveedor por defecto", "Codex CLI", "Google Gemini", "Imagen API", "API key", "generate_image"],
  threads: ["Modelo por defecto", "Modelo de respaldo", "Modelo para chats", "Modelo para títulos automáticos", "Workspace por defecto", "Rama actual (checkout)", "Nuevo worktree", "Archivar hilos al finalizar sus PRs", "Herramientas MCP", "Cargar herramientas bajo demanda"],
  automations: ["Automatizaciones", "Nueva automatización", "Suscripciones de hilos", "Historial de ejecuciones"],
  skills: ["Skills del sistema", "Conflictos de skills"],
  instructions: ["Instrucciones", "Generales", "Código", "Instalación por nodo", "Conflictos de instrucciones"],
  connectors: ["Conectores MCP", "Añadir conector", "Conectar", "Credenciales", "Ámbito"],
  memories: ["Memorias", "Decisiones", "Lecciones"],
  projects: ["Proyectos", "Repositorios", "Carpeta de proyectos", "Issues en el Kanban"],
  "source-control": ["Actualizar la rama del hilo automáticamente", "Auto-pull", "Sincronizar rama"],
  worktrees: ["Ubicación por defecto", "Convención de nombres de rama", "Eliminar el worktree al borrar o archivar el hilo", "Eliminar el worktree al mergear su rama"],
  github: ["Conectar GitHub", "Cerrar sesión", "Vigilancia de pull requests", "Vigilar las PR al vincularlas", "watch_pulls_on_link"],
  tasks: ["Cerrar los servicios de los hilos al reiniciar Dory", "Dispositivos", "Los agentes pueden usar dispositivos"],
  ideas: ["Títulos de las ideas", "Sin títulos automáticos"],
};
