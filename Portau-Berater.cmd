@echo off
rem Startet den Portau-Berater auf http://localhost:8795 und oeffnet ihn im Browser.
rem Der Server leitet die KI-Anfragen an LM Studio (localhost:1234) weiter.
cd /d "%~dp0"
start "" http://localhost:8795/
python server.py
