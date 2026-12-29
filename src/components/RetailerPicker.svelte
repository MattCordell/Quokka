<script lang="ts">
  import { listRetailers } from '../lib/cdr/brandPaths';

  interface Props {
    busy: boolean;
    onchoose: (brandPath: string) => void;
    /** Called when the selection changes, before the button is pressed. */
    onselect?: () => void;
    label?: string;
    buttonText?: string;
    busyText?: string;
    note?: string;
  }

  let {
    busy,
    onchoose,
    onselect,
    label = 'Retailer for this plan',
    buttonText = 'Try this retailer',
    busyText = 'Importing…',
    note = 'If your retailer is not listed, enter the plan manually below.',
  }: Props = $props();

  const retailers = listRetailers();
  // Empty until the user picks, so nobody submits a wrong default by accident.
  let brandPath = $state('');

  function submit(event: SubmitEvent) {
    event.preventDefault();
    onchoose(brandPath);
  }
</script>

<form onsubmit={submit}>
  <label>
    {label}
    <select bind:value={brandPath} onchange={() => onselect?.()} required>
      <option value="" disabled>Choose a retailer</option>
      {#each retailers as retailer (retailer.brandPath)}
        <option value={retailer.brandPath}>{retailer.name}</option>
      {/each}
    </select>
  </label>
  <button type="submit" disabled={busy}>
    {busy ? busyText : buttonText}
  </button>
  <p class="note">{note}</p>
</form>

<style>
  form {
    margin-top: 0.75rem;
    max-width: 32rem;
  }

  label {
    display: block;
    margin-bottom: 0.5rem;
  }

  .note {
    color: #666;
    font-size: 0.875rem;
  }
</style>
