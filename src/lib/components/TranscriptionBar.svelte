<script lang="ts">
  import { onMount, onDestroy, untrack } from "svelte";
  import { vaultStore, type OpenFile } from "../stores/vault.svelte";
  import { dialogStore } from "../stores/dialogs.svelte";
  import { settingsStore } from "../stores/settings.svelte";
  import { transcriptFollow } from "../stores/transcriptFollow.svelte";
  import { editorBridge } from "../stores/editorBridge.svelte";
  import { listenEvent, type Unlisten } from "../services/events";
  import {
    startTranscription,
    stopTranscription,
    getTranscriptionModels,
    downloadTranscriptionModel,
    formatTranscriptLine,
    TRANSCRIPTION_MODELS,
    type TranscriptLineEvent,
    type TranscriptionStatusEvent,
    type ModelProgressEvent,
    type ModelInfo,
  } from "../services/transcription";

  let { file }: { file: OpenFile } = $props();

  // Held here: when another note is opened, `file` is that note already while
  // this bar goes away, and the last words are still to come. The object
  // knows the note's path, also after a rename.
  const note = untrack(() => file);

  let status = $state<"idle" | "listening" | "error">("idle");
  let errorMsg = $state<string | null>(null);
  let saveError = $state<string | null>(null);
  let starting = $state(false);
  let micOn = $state(true);
  let systemOn = $state(true);
  let partials = $state<{ mic: string | null; system: string | null }>({
    mic: null,
    system: null,
  });
  let models = $state<ModelInfo[]>([]);
  let downloadPct = $state<number | null>(null);
  let elapsedS = $state(0);
  /** The recording that is going on, if any. */
  let running: string | null = null;
  /**
   * Every recording of this bar from which something may still come: after
   * Stop, that is the last words. With what to call when that is over, and
   * whether they all got into the note.
   */
  const mine = new Map<string, (allIn: boolean) => void>();
  /** Those with a line that is nowhere but in a message: the note was closed, and could not be written. */
  const lost = new Set<string>();
  /** Every line so far is in the note, or could not be written. */
  let written: Promise<unknown> = Promise.resolve();
  /** The note is no longer on the screen. */
  let gone = false;
  let elapsedTimer: ReturnType<typeof setInterval> | undefined;
  const unlistens: Unlisten[] = [];

  const selectedModelId = $derived(settingsStore.settings.transcriptionModel);
  const selectedModel = $derived(
    models.find((m) => m.id === selectedModelId) ??
      TRANSCRIPTION_MODELS.map((m) => ({ ...m, downloaded: false })).find(
        (m) => m.id === selectedModelId,
      ),
  );
  const needsDownload = $derived(selectedModel ? !selectedModel.downloaded : false);

  async function refreshModels() {
    try {
      models = await getTranscriptionModels();
      errorMsg = null;
    } catch (e) {
      // Rust engine missing (2B not built / stub build) — surface once
      status = "error";
      errorMsg = String(e);
    }
  }

  onMount(() => {
    micOn = settingsStore.settings.transcriptionMic;
    systemOn = settingsStore.settings.transcriptionSystem;
    void refreshModels();

    void listenEvent<TranscriptLineEvent>("transcription-line", (line) => {
      if (!mine.has(line.session)) return;
      if (line.session === running) partials[line.source] = line.kind === "partial" ? line.text : null;
      if (line.kind === "final") written = Promise.all([written, write(line)]);
    }).then(listening);

    void listenEvent<TranscriptionStatusEvent>("transcription-status", (s) => {
      if (!mine.has(s.session)) return;
      if (s.state === "error") errorMsg = s.message ?? "Transcription error";
      if (s.state === "stopped") {
        // Not by Stop: no source works any more
        if (s.session === running) ended("error");
        over(s.session);
      }
    }).then(listening);

    void listenEvent<ModelProgressEvent>("transcription-model-progress", (p) => {
      if (p.error) {
        downloadPct = null;
        errorMsg = `Download failed: ${p.error}`;
        return;
      }
      if (p.done) {
        downloadPct = null;
        void refreshModels();
        return;
      }
      downloadPct = p.total > 0 ? Math.round((p.downloaded / p.total) * 100) : 0;
    }).then(listening);
  });

  function listening(unlisten: Unlisten) {
    unlistens.push(unlisten);
    release();
  }

  function over(session: string) {
    const done = mine.get(session);
    mine.delete(session);
    void written.then(() => done?.(!lost.has(session)));
    release();
  }

  /** Stop listening, once the note is off the screen and its last words are in. */
  function release() {
    if (gone && mine.size === 0) for (const unlisten of unlistens.splice(0)) unlisten();
  }

  onDestroy(() => {
    gone = true;
    if (running) void stop();
    release();
  });

  async function write(line: TranscriptLineEvent) {
    try {
      await vaultStore.appendToNote(note.path, "\n" + formatTranscriptLine(line.source, line.tMs, line.text));
      saveError = null;
    } catch (e) {
      console.error("[transcription] saving a line failed:", e);
      // An open note still has it, and says itself that it is not saved
      if (!vaultStore.openFiles.includes(note)) lost.add(line.session);
      const message = `"${line.text.trim()}" could not be saved in ${note.name}: ${e instanceof Error ? e.message : e}`;
      if (gone) void dialogStore.alert(message);
      else saveError = message;
    }
  }

  async function start() {
    errorMsg = null;
    saveError = null;
    const session = String(Date.now());
    const done = new Promise<boolean>((resolve) => mine.set(session, resolve));
    starting = true;
    try {
      await startTranscription(session, micOn, systemOn);
    } catch (e) {
      over(session);
      status = "error";
      errorMsg = String(e);
      return;
    } finally {
      starting = false;
    }
    // Loading the model takes a moment. The note was left meanwhile: nobody could stop this
    if (gone) {
      void stop();
      return;
    }
    // Or no source worked, and it is over already
    if (!mine.has(session)) {
      status = "error";
      return;
    }
    running = session;
    vaultStore.expectWords({ note, done, stop: () => void (running === session && stop()) });
    status = "listening";
    transcriptFollow.start();
    elapsedS = 0;
    elapsedTimer = setInterval(() => elapsedS++, 1000);
    settingsStore.update({ transcriptionMic: micOn, transcriptionSystem: systemOn });
  }

  function ended(next: "idle" | "error") {
    clearInterval(elapsedTimer);
    running = null;
    status = next;
    transcriptFollow.end();
    partials = { mic: null, system: null };
  }

  async function stop() {
    ended("idle");
    try {
      await stopTranscription();
    } catch (e) {
      console.error("[transcription] stop failed:", e);
    }
  }

  function download() {
    errorMsg = null;
    downloadPct = 0;
    try {
      void downloadTranscriptionModel(selectedModelId);
    } catch (e) {
      downloadPct = null;
      errorMsg = String(e);
    }
  }

  const elapsed = $derived(
    `${String(Math.floor(elapsedS / 60)).padStart(2, "0")}:${String(elapsedS % 60).padStart(2, "0")}`,
  );
</script>

<div
  class="flex flex-wrap items-center gap-3 px-3 py-2 text-xs"
  style="background-color: var(--bg-secondary); border-bottom: 1px solid var(--border);"
>
  <span
    class="inline-block h-2 w-2 rounded-full"
    style="background-color: {status === 'listening'
      ? '#4ade80'
      : status === 'error'
        ? '#e5534b'
        : 'var(--text-secondary)'};"
    title={status}
  ></span>

  {#if status === "listening"}
    <button
      class="rounded px-3 py-1"
      style="color: #e5534b; border: 1px solid var(--border); border-radius: var(--radius);"
      onclick={stop}
    >
      ■ Stop
    </button>
    <span style="color: var(--text-secondary); font-family: var(--font-mono);">{elapsed}</span>
    {#if !transcriptFollow.following}
      <button
        class="rounded px-3 py-1"
        style="color: var(--accent); border: 1px solid var(--accent); border-radius: var(--radius);"
        onclick={() => {
          transcriptFollow.resume();
          editorBridge.scrollToEnd?.();
        }}
        title="Jump to the newest transcript lines and keep following"
      >
        ⤓ Scroll to end
      </button>
    {/if}
  {:else if needsDownload}
    <button
      class="rounded px-3 py-1"
      style="color: var(--accent); border: 1px solid var(--accent); border-radius: var(--radius);"
      onclick={download}
      disabled={downloadPct !== null}
    >
      {#if downloadPct !== null}
        Downloading… {downloadPct}%
      {:else}
        ⬇ Download {selectedModel?.id} ({selectedModel?.sizeMb} MB)
      {/if}
    </button>
  {:else}
    <button
      class="rounded px-3 py-1"
      style="color: var(--accent); border: 1px solid var(--accent); border-radius: var(--radius);"
      onclick={start}
      disabled={starting}
    >
      ● Listen
    </button>
  {/if}

  <label class="flex items-center gap-1" style="color: var(--text-primary);">
    <input type="checkbox" bind:checked={micOn} disabled={status === "listening"} />
    Mic [me]
  </label>
  <label class="flex items-center gap-1" style="color: var(--text-primary);">
    <input type="checkbox" bind:checked={systemOn} disabled={status === "listening"} />
    System audio [audio]
  </label>

  {#each [errorMsg, saveError].filter(Boolean) as message (message)}
    <span style="color: #e5534b;">{message}</span>
  {/each}

  {#if status === "listening" && (partials.mic || partials.system)}
    <div class="basis-full" style="color: var(--text-secondary); font-style: italic;">
      {#if partials.system}<div>[audio] {partials.system}</div>{/if}
      {#if partials.mic}<div>[me] {partials.mic}</div>{/if}
    </div>
  {/if}
</div>
