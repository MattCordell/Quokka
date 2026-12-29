<script lang="ts">
  import { BarChart } from 'layerchart';
  import 'layerchart/core.css';

  interface DataPoint {
    label: string;
    value: number;
  }

  interface Props {
    data: DataPoint[];
    format: (value: number) => string;
    valueLabel: string;
    categoryLabel: string;
    tickEvery?: number;
    height?: number;
  }

  let { data, format, valueLabel, categoryLabel, tickEvery = 1, height = 220 }: Props = $props();

  let total = $derived(data.reduce((sum, d) => sum + d.value, 0));
  let summary = $derived(`${valueLabel} by ${categoryLabel}; total ${format(total)}`);
  let xTicks = $derived(data.filter((_, i) => i % tickEvery === 0).map((d) => d.label));
</script>

<figure class="chart">
  <!-- role="img" flattens its subtree from the a11y tree, so it wraps only the visual chart —
       the sr-only fallback table below stays a sibling, reachable by assistive tech. -->
  <div role="img" aria-label={summary}>
    <BarChart
      {data}
      x="label"
      y="value"
      {height}
      padding="auto"
      props={{
        xAxis: { ticks: xTicks },
        yAxis: { format },
      }}
    />
  </div>
  <!-- A table ignores a height of 1px, so its wrapper is what gets hidden. -->
  <div class="sr-only">
    <table>
      <caption>{summary}</caption>
      <thead>
        <tr>
          <th>{categoryLabel}</th>
          <th>{valueLabel}</th>
        </tr>
      </thead>
      <tbody>
        {#each data as d, i (i)}
          <tr>
            <td>{d.label}</td>
            <td>{format(d.value)}</td>
          </tr>
        {/each}
      </tbody>
    </table>
  </div>
</figure>

<style>
  .chart {
    position: relative;
    margin: 0;
  }
</style>
