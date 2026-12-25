# analysis

Measures the presence rule. See `docs/band.md` for what the numbers mean.

    python -m analysis.measure          # prints the tables that docs/band.md must contain
    python -m analysis.export           # rewrites capture/band-recordings.json for the site
    python -m analysis.fetch_external   # rebuilds data/qol-fitbit-hr.json (needs network)

Standard library only. `data/qol-fitbit-hr.json` is derived from QoL_Stress 1.1.0
(Calvo, Cejudo and Martin, PhysioNet, CC BY 4.0).
