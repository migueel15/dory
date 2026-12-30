import { Component, type ErrorInfo, type ReactNode } from "react";

// SettingsErrorBoundary keeps a render failure inside the settings interface:
// the modal, the composer and the draft around it stay mounted.
export class SettingsErrorBoundary extends Component<{ children: ReactNode }, { error: unknown }> {
  state = { error: null as unknown };

  static getDerivedStateFromError(error: unknown) {
    return { error };
  }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    console.error("settings: render error", error, info.componentStack);
  }

  render() {
    if (this.state.error) {
      return (
        <div role="alert" className="m-4 rounded-xl border border-danger-border bg-danger-subtle p-4 text-sm text-danger-text">
          <h2 className="font-semibold">No se pudo mostrar esta sección</h2>
          <p className="mt-1">El resto de Dory y tus borradores siguen intactos.</p>
          <button type="button" className="mt-3 rounded-md border border-danger-border px-3 py-1.5 font-medium" onClick={() => this.setState({ error: null })}>
            Volver a intentar
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}
