FROM python:3.11-slim

WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY . .

ENV DATABASE=/app/data/dicta.db
EXPOSE 9091

CMD ["gunicorn", "app:app", "--bind", "0.0.0.0:9091", "--workers", "1", "--threads", "4"]
