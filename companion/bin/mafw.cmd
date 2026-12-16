@echo off
if not defined MAFW_NODE set "MAFW_NODE=node"
"%MAFW_NODE%" "%~dp0mafw.js" %*
