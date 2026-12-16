@echo off
cd /d "%~dp0"
node track-entry-signals-local.mjs >> track-entry-signals.log 2>&1
