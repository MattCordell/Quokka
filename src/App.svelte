<script lang="ts">
  import Plans from './screens/Plans.svelte';
  import Usage from './screens/Usage.svelte';

  type Tab = 'plans' | 'usage' | 'compare';
  let active = $state<Tab>('plans');
</script>

<header>
  <div class="column">
    <h1>Quokka <span class="tagline">Electricity Retail Comparator</span></h1>
    <nav aria-label="Main">
      <button
        aria-current={active === 'plans' ? 'true' : undefined}
        onclick={() => (active = 'plans')}
      >
        Plans
      </button>
      <button
        aria-current={active === 'usage' ? 'true' : undefined}
        onclick={() => (active = 'usage')}
      >
        Usage data
      </button>
      <button
        aria-current={active === 'compare' ? 'true' : undefined}
        onclick={() => (active = 'compare')}
      >
        Compare
      </button>
    </nav>
  </div>
</header>

<main class="column">
  {#if active === 'plans'}
    <Plans />
  {:else if active === 'usage'}
    <Usage />
  {:else}
    {#await import('./screens/Compare.svelte')}
      <p role="status">Loading the comparison…</p>
    {:then { default: Compare }}
      <Compare />
    {:catch}
      <p class="error" role="alert">
        The Compare screen did not load. Check your internet connection, then reload the page.
      </p>
    {/await}
  {/if}
</main>

<style>
  header {
    border-bottom: 1px solid var(--color-border);
    background: var(--color-surface);
  }

  .column {
    box-sizing: border-box;
    max-width: var(--width-page);
    margin: 0 auto;
    padding: 0 var(--space-4);
  }

  h1 {
    padding-top: var(--space-4);
    color: var(--color-accent);
    font-size: var(--text-xl);
  }

  .tagline {
    margin-left: var(--space-1);
    color: var(--color-muted);
    font-size: var(--text-sm);
    font-weight: 400;
  }

  nav {
    display: flex;
    gap: var(--space-1);
    margin-top: var(--space-2);
  }

  nav button {
    padding: var(--space-3);
    border: 0;
    border-bottom: 3px solid transparent;
    border-radius: var(--radius-sm) var(--radius-sm) 0 0;
    background: transparent;
    color: var(--color-muted);
  }

  nav button:hover {
    background: var(--color-hover);
    color: var(--color-text);
  }

  nav button[aria-current='true'] {
    border-bottom-color: var(--color-accent);
    color: var(--color-text);
    font-weight: 700;
  }

  /* Inside the button: the tabs touch the header edge, which would hide an outer ring. */
  nav button:focus-visible {
    outline-offset: -3px;
  }

  main.column {
    padding-top: var(--space-5);
    padding-bottom: var(--space-6);
  }
</style>
