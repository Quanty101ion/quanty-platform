# Heartbeat ноутбука

Скрипт `laptop-heartbeat.ps1` раз в минуту отправляет на `POST /api/heartbeat` статус ноутбука:
хост, CPU (модель и загрузка), RAM, GPU (через `nvidia-smi`, если есть), диски, аптайм и необязательный список задач `-Jobs`.
Ноутбук считается офлайн, если heartbeat не приходил больше 3 минут.

Ключ хранится в `laptop.key` рядом со скриптом, зашифрованный DPAPI (CurrentUser). Его нельзя класть в аргументы задачи или в открытый `.env`.

## Установка на ноутбук Quanty

Папка: `C:\Users\Кванти\QuantyHub\`.

1. `install-heartbeat.ps1` копирует скрипт и регистрирует задачу `QuantyHeartbeat` (при входе и каждую минуту, без окна).
2. Один раз сохрани ключ (значение из Railway → quanty-hub → Variables → `LAPTOP_KEY`):

```powershell
powershell -ExecutionPolicy Bypass -File "C:\Users\Кванти\QuantyHub\laptop-heartbeat.ps1" -SaveKey
```

После ввода ключ пишется через DPAPI и сразу уходит пробный heartbeat.

## Формат запроса

```http
POST /api/heartbeat
X-Laptop-Key: <LAPTOP_KEY>
Content-Type: application/json

{"hostname":"QUANTY","cpu":{"name":"...","loadPercent":12},"ram":{"totalGB":32,"usedGB":11.2},
 "gpu":[{"name":"RTX","loadPercent":5,"memUsedMB":900,"memTotalMB":8192}],
 "disks":[{"name":"C:","freeGB":25.4,"totalGB":475}],"jobs":["LoRA training"],"uptimeHours":5.2}
```

## Скрытый запуск

Задача `QuantyHeartbeat` запускает `wscript.exe //B run-hidden.vbs`, а тот — `powershell` с окном стиля 0, поэтому консоль не мелькает. Пересоздать задачу (ключ `laptop.key` не затрагивается): `powershell -ExecutionPolicy Bypass -File install-heartbeat.ps1`.
