<!--
  Everything to check about one plan from Energy Made Easy, imported or refused (#81, ADR-0018).
  It only displays: the wording of each flag comes from the mapper layer. It says nothing about
  how the plan was chosen, so any import route can use it.
-->
<script lang="ts">
  import type { Snippet } from 'svelte';
  import { groupFlags, type ImportFlag } from '../lib/cdr';

  interface Props {
    heading: string;
    summary: string;
    /** How the link names the plan, so two panels' links can be told apart. */
    planLabel: string;
    /** The plan's page on Energy Made Easy. */
    planUrl: string;
    /** Why the plan was refused; none for an imported plan. */
    reasons?: ImportFlag[];
    /** Choices made while importing that the user should check. */
    notes?: string[];
    /** Changes made to the published start and end times. */
    adjustments?: string[];
    /** Features of the plan that Quokka cannot represent. */
    flags: ImportFlag[];
    /** A warning that belongs with the things to check. */
    children?: Snippet;
    /** Buttons for this import. */
    actions?: Snippet;
  }

  let {
    heading,
    summary,
    planLabel,
    planUrl,
    reasons = [],
    notes = [],
    adjustments = [],
    flags,
    children,
    actions,
  }: Props = $props();

  const id = $props.id();
  let groups = $derived(groupFlags(flags));
</script>

<section class="import-panel stack" aria-labelledby="{id}-heading">
  <h4 id="{id}-heading">{heading}</h4>
  <p>{summary}</p>
  <p>
    <a href={planUrl} target="_blank" rel="noopener noreferrer">
      Check {planLabel} on Energy Made Easy (opens in a new tab)
    </a>
  </p>

  {#if reasons.length > 0}
    <h5>Why it cannot be imported</h5>
    <ul>
      {#each reasons as reason, i (i)}
        <li>{reason.text}</li>
      {/each}
    </ul>
  {/if}

  {#if notes.length > 0}
    <h5>Check these before saving</h5>
    <ul>
      {#each notes as note, i (i)}
        <li>{note}</li>
      {/each}
    </ul>
  {/if}

  {#if adjustments.length > 0}
    <h5>Start and end times changed to match how Quokka stores them</h5>
    <ul>
      {#each adjustments as adjustment, i (i)}
        <li>{adjustment}</li>
      {/each}
    </ul>
  {/if}

  {@render children?.()}

  {#if groups.length > 0}
    <p>Not imported, check the retailer's plan documents:</p>
    {#each groups as group (group.heading)}
      <h5>{group.heading}</h5>
      <ul>
        {#each group.flags as item, i (i)}
          <li>{item.text}</li>
        {/each}
      </ul>
    {/each}
  {/if}

  {#if actions}
    <div class="actions">{@render actions()}</div>
  {/if}
</section>

<style>
  .import-panel {
    padding: var(--space-4);
    gap: var(--space-3);
    border: 1px solid var(--color-control-edge);
    border-radius: var(--radius-sm);
    background: var(--color-bg);
    /* Long published names and links must not push the page wider than a phone. */
    overflow-wrap: anywhere;
  }

  ul {
    max-width: var(--width-prose);
    margin: 0;
    padding-left: var(--space-5);
  }

  li + li {
    margin-top: var(--space-1);
  }
</style>
