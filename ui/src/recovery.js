export async function openViewRecovery(context) {
  let initial = null, error = "", pending, writing;
  if (context.view_state !== 1) return { initial, error };
  try {
    const port = await window.orqella.viewState({
      schema: "files.view", version: 1,
      restore(state) {
        if (state && (typeof state.root !== "string" || typeof state.path !== "string" ||
            typeof state.hidden !== "boolean" || (state.preview !== null && typeof state.preview !== "string") ||
            typeof state.downloadUncertain !== "boolean" ||
            (state.selection !== undefined && (!Array.isArray(state.selection) ||
              state.selection.length > 10000 || state.selection.some(id => typeof id !== "string"))) ||
            (state.scroll !== undefined && (!Number.isFinite(state.scroll) || state.scroll < 0)) ||
            (state.view !== undefined && !["grid", "list"].includes(state.view)))) return false;
        initial = state;
        return true;
      },
    });
    return {
      initial, error,
      save(value, status) {
        pending = value;
        writing ??= (async () => {
          try {
            while (pending) {
              const snapshot = pending; pending = undefined;
              await port.save(snapshot, { dirty: snapshot.downloadUncertain });
            }
            status("");
          } catch (error) { status(`View recovery: ${error.message}`); }
        })().finally(() => { writing = undefined; });
        return writing;
      },
    };
  } catch (failure) { return { initial, error: `View recovery unavailable: ${failure.message}` }; }
}
