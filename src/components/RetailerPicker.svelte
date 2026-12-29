<script lang="ts">
  import { listRetailers } from '../lib/cdr/brandPaths';

  interface Props {
    busy: boolean;
    onchoose: (brandPath: string) => void;
  }

  let { busy, onchoose }: Props = $props();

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
    Retailer for this plan
    <select bind:value={brandPath} required>
      <option value="" disabled>Choose a retailer</option>
      {#each retailers as retailer (retailer.brandPath)}
        <option value={retailer.brandPath}>{retailer.name}</option>
      {/each}
    </select>
  </label>
  <button type="submit" disabled={busy}>
    {busy ? 'Importing…' : 'Try this retailer'}
  </button>
  <p class="note">If your retailer is not listed, enter the plan manually below.</p>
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
