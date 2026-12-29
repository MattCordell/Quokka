<script lang="ts">
  interface Props {
    days: number;
  }

  let { days }: Props = $props();
</script>

{#if days > 0}
  <p class="banner" role="status">
    ⚠ This period includes estimated or substituted reads on <strong>{days}</strong> day{days === 1
      ? ''
      : 's'}
  </p>
{/if}
