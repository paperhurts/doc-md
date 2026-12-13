<script lang="ts">
  /**
   * The window for "Import from Google Keep…" (#74): what is in the chosen
   * folder, the progress of the import, and the report. It only shows
   * `keepImportStore`; the store does the work.
   */
  import { keepImportStore } from "../stores/keepImport.svelte";
  import {
    count,
    describeScan,
    describeStop,
    formatReport,
    reportRows,
  } from "../services/keepImportText";

  const phase = $derived(keepImportStore.phase);
  let copied = $state(false);

  // A new report has not been copied yet
  $effect(() => {
    if (phase.kind !== "report") copied = false;
  });

  function close() {
    void keepImportStore.close();
  }

  function handleKeydown(e: KeyboardEvent) {
    if (phase.kind === "idle") return;
    if (e.key === "Escape" && !keepImportStore.busy) {
      e.preventDefault();
      close();
    }
  }

  async function copyReport() {
    if (phase.kind !== "report") return;
    try {
      await navigator.clipboard.writeText(formatReport(phase.report));
      copied = true;
    } catch {
      copied = false;
    }
  }

  const percent = (done: number, total: number) => (total > 0 ? Math.round((done / total) * 100) : 0);
</script>

<svelte:window onkeydown={handleKeydown} />

{#if phase.kind !== "idle"}
  <div
    class="fixed inset-0 z-[55] flex items-start justify-center px-4 pt-24"
    style="background: var(--modal-backdrop);"
    data-testid="keep-import"
  >
    <div
      class="flex max-h-[70vh] w-full max-w-lg flex-col p-5 shadow-2xl"
      style="background-color: var(--bg-secondary); border: 1px solid var(--border-strong); border-radius: var(--radius-lg);"
      role="dialog"
      aria-modal="true"
      aria-labelledby="keep-import-title"
    >
      <h2 id="keep-import-title" class="mb-3 text-sm font-semibold" style="color: var(--text-primary);">
        Import from Google Keep
      </h2>

      {#if phase.kind === "scanning"}
        <p class="text-sm" style="color: var(--text-secondary);" aria-live="polite">
          {#if phase.total === 0}
            Choose the Keep folder of your unzipped Google Takeout export.
          {:else}
            Reading the export: {phase.done.toLocaleString("en-US")} of {phase.total.toLocaleString("en-US")}
          {/if}
        </p>
      {:else if phase.kind === "empty"}
        <p class="mb-4 text-sm" style="color: var(--text-primary);">
          No Keep notes were found in <strong>{phase.folder}</strong>.
        </p>
        <p class="mb-4 text-sm" style="color: var(--text-secondary);">
          Choose the <strong>Keep</strong> folder inside your unzipped Takeout export: the one with a
          <code>.json</code> file for every note.
        </p>
        <div class="flex justify-end gap-2">
          <button class="btn" onclick={close}>Close</button>
          <button class="btn primary" onclick={() => keepImportStore.start()}>Choose another folder</button>
        </div>
      {:else if phase.kind === "preview"}
        <p class="mb-2 text-sm" style="color: var(--text-secondary);">
          In <strong style="color: var(--text-primary);">{phase.folder}</strong>:
        </p>
        <ul class="mb-3 list-disc space-y-1 pl-5 text-sm" style="color: var(--text-primary);" data-testid="keep-preview">
          {#each describeScan(phase.scan, keepImportStore.noteDir, keepImportStore.attachmentDir) as line}
            <li>{line}</li>
          {/each}
        </ul>
        <p class="mb-4 text-xs" style="color: var(--text-secondary);">
          Nothing in your vault is replaced: a note whose name is taken gets a number, and a note that was
          imported before is left as it is. Each note keeps the date it was last edited in Keep.
        </p>
        <div class="flex justify-end gap-2">
          <button class="btn" onclick={close}>Cancel</button>
          <button
            class="btn primary"
            disabled={phase.scan.notes.length === 0}
            onclick={() => keepImportStore.confirm()}
          >
            Import {count(phase.scan.notes.length, "note")}
          </button>
        </div>
      {:else if phase.kind === "importing"}
        <p class="mb-2 text-sm" style="color: var(--text-primary);" aria-live="polite">
          Importing: {phase.done.toLocaleString("en-US")} of {phase.total.toLocaleString("en-US")}
        </p>
        <div
          class="mb-4 h-1.5 w-full overflow-hidden rounded"
          style="background-color: var(--bg-surface);"
          role="progressbar"
          aria-valuemin="0"
          aria-valuemax="100"
          aria-valuenow={percent(phase.done, phase.total)}
        >
          <div class="h-full" style="width: {percent(phase.done, phase.total)}%; background-color: var(--accent);"></div>
        </div>
        <div class="flex justify-end">
          <button class="btn" disabled={phase.stopping} onclick={() => keepImportStore.stop()}>
            {phase.stopping ? "Stopping…" : "Stop"}
          </button>
        </div>
      {:else if phase.kind === "report"}
        {@const report = phase.report}
        {@const stop = describeStop(report)}
        <div class="min-h-0 flex-1 overflow-y-auto" data-testid="keep-report">
          <table class="mb-3 w-full text-sm" style="color: var(--text-primary);">
            <tbody>
              {#each reportRows(report) as row}
                <tr>
                  <td class="py-0.5 pr-4" style="color: var(--text-secondary);">{row.label}</td>
                  <td class="py-0.5 text-right font-semibold tabular-nums">{row.value.toLocaleString("en-US")}</td>
                </tr>
              {/each}
            </tbody>
          </table>

          {#if stop}
            <p class="mb-3 text-sm" style="color: var(--warning, #d97706);">{stop}</p>
          {/if}

          {#if report.failures.length > 0}
            <h3 class="mb-1 text-xs font-semibold" style="color: var(--text-primary);">Not imported</h3>
            <ul class="mb-3 space-y-0.5 text-xs" style="color: var(--text-secondary);" data-testid="keep-failures">
              {#each report.failures as problem}
                <li><span style="color: var(--text-primary);">{problem.file}</span>: {problem.problem}</li>
              {/each}
            </ul>
          {/if}

          {#if report.warnings.length > 0}
            <h3 class="mb-1 text-xs font-semibold" style="color: var(--text-primary);">
              Imported with something missing
            </h3>
            <ul class="mb-3 space-y-0.5 text-xs" style="color: var(--text-secondary);" data-testid="keep-warnings">
              {#each report.warnings as problem}
                <li><span style="color: var(--text-primary);">{problem.file}</span>: {problem.problem}</li>
              {/each}
            </ul>
          {/if}

          <p class="text-xs" style="color: var(--text-secondary);">
            The notes are in <code>{keepImportStore.noteDir}/</code>. If this vault syncs, they reach your
            other devices with the next sync.
          </p>
          {#if phase.refreshFailed}
            <p class="mt-2 text-xs" style="color: var(--warning, #d97706);">
              The notes are written, but the app could not refresh its list of files. They will show after
              you restart doc-md.
            </p>
          {/if}
        </div>
        <div class="mt-4 flex shrink-0 justify-end gap-2">
          <button class="btn" onclick={copyReport}>{copied ? "Copied" : "Copy report"}</button>
          <button class="btn primary" onclick={close}>Done</button>
        </div>
      {:else if phase.kind === "error"}
        <p class="mb-4 text-sm" style="color: var(--error, #ef4444);" role="alert">{phase.message}</p>
        <div class="flex justify-end">
          <button class="btn primary" onclick={close}>Close</button>
        </div>
      {/if}
    </div>
  </div>
{/if}

<style>
  .btn {
    border-radius: 0.25rem;
    border: 1px solid var(--border);
    padding: 0.25rem 0.75rem;
    font-size: 0.75rem;
    color: var(--text-secondary);
  }
  .btn.primary {
    border-color: var(--accent);
    background-color: var(--accent);
    font-weight: 600;
    color: var(--bg-primary);
  }
  .btn:disabled {
    opacity: 0.5;
    cursor: default;
  }
  code {
    font-size: 0.9em;
  }
</style>
