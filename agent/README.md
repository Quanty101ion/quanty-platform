# Heartbeat ноутбука

Скрипт `laptop-heartbeat.ps1` раз в минуту отправляет на `POST /api/heartbeat` статус ноутбука:
хост, CPU (модель и загрузка), RAM, GPU (через `nvidia-smi`, если есть), диски, аптайм и необязательный список задач `-Jobs`.
Ноутбук считается офлайн, если heartbeat не приходил больше 3 минут.

## Запуск вручную

1. Возьми `LAPTOP_KEY` в Railway: проект **quanty-hub** → сервис **quanty-hub** → Variables.
2. Проверка одним запросом:
   ```powershell
   powershell -ExecutionPolicy Bypass -File .\laptop-heartbeat.ps1 -Url https://<домен> -Key <LAPTOP_KEY> -Once
   ```
3. Постоянно (раз в минуту): тот же запуск без `-Once`.

## Автозапуск (по желанию)

```powershell
setx QUANTY_URL "https://<домен>"
setx QUANTY_LAPTOP_KEY "<LAPTOP_KEY>"
$a = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument '-WindowStyle Hidden -ExecutionPolicy Bypass -File "D:\Quanty\agent\laptop-heartbeat.ps1"'
$t = New-ScheduledTaskTrigger -AtLogOn
Register-ScheduledTask -TaskName 'QuantyHeartbeat' -Action $a -Trigger $t
```
Удалить: `Unregister-ScheduledTask -TaskName QuantyHeartbeat -Confirm:$false`.

## Формат запроса

```http
POST /api/heartbeat
X-Laptop-Key: <LAPTOP_KEY>
Content-Type: application/json

{"hostname":"QUANTY","cpu":{"name":"...","loadPercent":12},"ram":{"totalGB":32,"usedGB":11.2},
 "gpu":[{"name":"RTX","loadPercent":5,"memUsedMB":900,"memTotalMB":8192}],
 "disks":[{"name":"C:","freeGB":25.4,"totalGB":475}],"jobs":["LoRA training"],"uptimeHours":5.2}
```
