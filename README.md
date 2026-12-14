# Bridge Lab — Toothpick Evolution

A small, client-side genetic algorithm visualization: candidate toothpick trusses are tested under a rising center load, ranked mostly by the load they hold, and bred into the next generation.

## Run locally

No build step, backend, package install, or runtime dependency is required. Python 3 is used only to serve the static files:

```sh
npm run dev
```

Open <http://localhost:8000>. Run the model and persistence tests with:

```sh
npm test
```

## Experiment controls

- **Start evolving / Pause evolution** — test the population and continue into later generations.
- **Step** — finish the current bridge test and move to the next candidate.
- **Fast-forward generation** — reveal scores for the rest of the current generation immediately.
- **Surprise!** — toggle rapid, reduced-drawing evolution across successive generations; switch it off to return to the visual load tests.
- **Test speed** — change how quickly the displayed load rises, from 1× to 8×.
- **Mutation rate / strength** — adjust how often structural mutations occur and how far joints can move in subsequent generations.
- **Selection pressure** — adjust tournament size; lower values preserve more varied parent choices, while higher values favor top-scoring bridges.
- **Diversity readout** — inspect unique genomes and average normalized gene distance in the current population.
- **Glue joint strength** — tune the nominal glue capacity from 0.44× to 1.44× the modeled wood tension strength; changing it restarts the same seeded population for a fair comparison.
- **Experiment seed / New run** — reset to a reproducible starting population. The same seed and settings produce the same genomes and scores.
- **Select a bridge / Replay test** — inspect a candidate or replay its recorded load-to-failure result.
- **Save run / Restore saved / Delete saved** — store a versioned snapshot in this browser's `localStorage`. No run data is uploaded.
- **Export run / Import run** — download or load a portable JSON checkpoint without changing the browser save slot.
- **Maximum population** — cap the next generation between 24 and 192 (default 192) even when adaptive growth is off. The cap travels with the checkpoint.

The population contains 24 candidates. Evolution uses tournament selection, two elites, and a seeded pseudo-random generator. The genome stores joint coordinates and a variable set of links rather than a fixed mesh. Mutations reconstruct joints from two legal stick lengths, grow triangles outward from boundary edges, and remove or retriangulate eligible joints. Crossover accepts donor positions only if all the resulting members match the cutting stock. Each new run is repeatable with the same seed and settings. The diversity readout measures genotype differences, not structural quality. Runs from before measured stock lengths cannot be restored; start a new run on this model. A load-ranked upper-braced candidate is retained when global elites are all shallow, giving deeper shapes a chance without changing how bridges are scored.

### Physics

The simulator scores each candidate as a **2D, pin-jointed truss** under a growing center load with an 8-toothpick span. The end supports and center load point are fixed. The continuous bottom chord lies on the support line: each adjacent pair of base joints shares a member bounding a cell. The number and spacing of base joints can evolve, with no fixed rows above them. The validator rejects gaps, disconnected cells, crossed members, nearly flat corners (within 12° of flat or folded back), and members outside the inclusive 0.4-to-1-toothpick length range. Set the full stock length before starting a new run; default 65 mm. Each member is a whole millimeter cut from 40% to 100% of that stock length, or an uncut full toothpick even if its length contains a fraction. Coordinates are constructed to those lengths and checked to within 0.019 mm of an allowed length for numeric precision. The selected bridge has a grouped center-to-center cut list for one side; physical overlap allowance and cross-bracing are not modeled. Each unique segment costs one whole toothpick, even if shared by two cells; the side-truss budget is 200. Raised outer joints also need at least 0.4 toothpicks of clearance. Two crowded tips can become one when the surviving tip already connects to a shared foot and can reach the other foot with a legal stick; otherwise the candidate is rejected. When enabled (off by default), an automatic outline pass can add one legal stick to close an empty triangular notch formed by two adjacent boundary sticks. It repeats on the updated outline until no such gap can be closed or the 200-stick budget is reached. The added sticks are counted, weighed, drawn, load-tested, and shown in the cut list, but do not change the evolved genome. Only bounded triangular faces are allowed. An initially singular bridge is rejected before ranking. Cross-struts between the two sides of a physical bridge are outside the 2D simulation and do not evolve. Saved runs from the earlier unconstrained model are incompatible. Stable load is displayed without weight adjustment. Fitness deducts 0.002 kg-equivalent per full toothpick length of installed material, including any automatic triangle braces. Total installed length is used as a weight proxy, not a simulated self-weight load.

A linear-elastic truss solver calculates axial member forces. Each member has a wood tension/compression capacity; tensile members also have a glue-bond capacity at each endpoint. The glue control scales its capacity relative to the 120 N reference wood-tension value; its conservative default is 0.44× (about 53 N), with an adjustable range of 0.44×–1.44×. Glue bonds use a simplified, fixed 0.4-inch lap-joint assumption, and axial tension is treated as the bond demand; compression is treated as direct wood bearing and limited by the buckling model. A failed bond removes its attached member; a wood failure removes the member directly. The solver attempts a new static equilibrium after each deterministic failure, and the visual load ramp interpolates between the recorded events, so animation speed does not affect the score.

The genetic algorithm uses full-precision, weight-adjusted fitness for rankings and selection. Displayed results and charts still show raw kg-equivalent loads to hundredths. Each new shape species gets five generations of protected breeding. After that, a species gets a guaranteed champion and access to reserved breeding only if its strongest bridge holds at least half the current leader’s raw load. All viable bridges remain eligible for the unrestricted mating slots. A species returning after an absence does not restart its grace period. Species are grouped by roof shape and bracing density, and each label selects its current representative. Population response defaults to 25%: an 8% rise in generation-average raw load asks for about 2% growth, and a decline asks for shrinkage. Changes under 0.03 kg or 3% are ignored; adjustment is bounded to ±10% per generation and 24–192 candidates overall. Zero disables automatic sizing. Effective mutation strength is the chosen strength multiplied by √(24 / population), so a fourfold population takes half-size steps.

## Important limitations

This is an **educational approximation**, not a structural-engineering or construction-safety tool. The starting member strengths (120 N in tension and 28 N in compression for a unit-length member) are tuning assumptions, not measured toothpick data. The glue setting is an illustrative calibration, not an authoritative Elmer's product specification: Pi Symphony's [white-glue test](http://www.pisymphony.com/toothpick/GLUETEST/gluetest.html) reports a 12–39 lbf range across 50 specimens and five products (including two Elmer's and three Titebond products), but does not publish per-product results. Those specimens used 0.4-inch overlaps and do not establish a school-glue strength. The simulation assumes identical lap joints and does not model glue area, peel, surface prep, cure variation, or joint-group interaction. It also omits toothpick self-weight, three-dimensional bracing, out-of-plane twisting, material variation, dynamic vibration, and nonlinear bending. Real bridges may behave very differently. Do not use the displayed loads to design or certify a real structure.

## Manual smoke checks

After `npm run dev`, verify:

1. The initial bridge and candidate lineup appear; **Start**, **Pause**, and **Resume** preserve the current load progress.
2. **Step** advances one bridge, **Fast-forward generation** completes the current lineup, and **Surprise!** runs through multiple generations with reduced drawing until toggled off. The next generation updates the history chart, diversity readout, and rankings.
3. Selecting a tested bridge and replaying it shows the same failure sequence; resetting to the same seed reproduces the run.
4. Save, restore, and delete a run; confirm speed, mutation, selection, and glue settings round-trip, a partial test resumes paused, and a completed generation remains inspectable.
5. At desktop and narrow widths (e.g. 1280 px and 375 px), controls and cards remain usable. Tab through the controls, activate them with Enter/Space, and check the page with reduced motion enabled.

## Inspiration and attribution

The interaction pattern was inspired by [HTML5 Genetic Cars](https://github.com/red42/HTML5_Genetic_Cars): seeded runs, population controls, replay, and generation history. This project does not reuse its source code, physics engine, or artwork.

## Publish to GitHub Pages

From the source checkout, run `python3 scripts/stage-pages.py HEAD /path/to/gh-pages-worktree`, then commit and push the staged Pages files on `gh-pages`. Use the existing branch checkout, not a new empty deployment directory: keep older `releases/<commit>/` directories and the old unversioned assets so tabs opened before the update can still load their modules. The Pages shell points its script, Worker dependency graph, styles and icon into one immutable source-commit directory. The source checkout and `npm run dev` keep their normal relative paths. After deployment, check that the public HTML has the expected `data-build` commit and that the versioned Worker and modules load.
