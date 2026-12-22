<script lang="ts">
  /**
   * The system's picture picker (#75). One file input kept in the page: on
   * iOS, `accept="image/*"` without `capture` offers Take Photo, Photo
   * Library and Choose File, and needs no photo-library permission (the
   * picker runs outside the app). The camera needs NSCameraUsageDescription,
   * which is in src-tauri/Info.ios.plist.
   *
   * One picture at a time. Cancelling fires nothing at all, so there is no
   * state here to get stuck.
   */
  let {
    onpick,
  }: {
    /** The picture that was taken or chosen. */
    onpick: (file: File) => void;
  } = $props();

  let input: HTMLInputElement;

  /**
   * Show the picker. Call it directly from the tap's handler, before any
   * `await`: a browser only opens a picker from within the gesture itself.
   */
  export function open() {
    // Otherwise choosing the same file twice in a row fires no "change"
    input.value = "";
    input.click();
  }

  function handleChange() {
    const file = input.files?.[0];
    input.value = "";
    if (file) onpick(file);
  }
</script>

<input
  bind:this={input}
  class="photo-input"
  type="file"
  accept="image/*"
  tabindex="-1"
  aria-hidden="true"
  onchange={handleChange}
/>

<style>
  /* Out of sight but still rendered: an input with display:none does not
     reliably open its picker from click() on iOS */
  .photo-input {
    position: absolute;
    width: 1px;
    height: 1px;
    opacity: 0;
    overflow: hidden;
    pointer-events: none;
  }
</style>
