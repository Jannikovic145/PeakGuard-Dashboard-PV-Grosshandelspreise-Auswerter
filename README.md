# PeakGuard-Dashboard-PV-Grosshandelspreise-Auswerter
Interactive dashboard comparing German day-ahead electricity prices (EPEX) with PV feed-in power (PVGIS) – hourly, daily, monthly view.

PeakGuard – Großhandelspreise vs. PV-Einspeisung
Interaktives Dashboard zur Gegenüberstellung von Day-Ahead-Großhandelspreisen (EPEX Spot, Deutschland) und modellierter PV-Einspeiseleistung (PVGIS-Basis).
Features

Stündliche, tägliche und monatliche Aggregation
Jahresfilter mit automatischer Modellierung fehlender Jahre (±3% Variation auf PVGIS-Basisprofil)
Dual-Achsen-Chart: Preis (€/MWh) + Einspeisung (W)
Statistik-Kacheln inkl. Negativpreis-Zähler

Dateien

peakguard_dashboard_claude.jsx – React-Version (Claude.ai Artifact)
peakguard_dashboard_standalone.html – Standalone, lokal ohne Build-Tool nutzbar

Datenquellen

Großhandelspreise: ENTSO-E / SMARD
PV-Einspeisung: PVGIS (EU JRC)
