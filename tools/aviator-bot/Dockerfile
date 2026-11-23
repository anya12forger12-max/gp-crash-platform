FROM node:20-slim

WORKDIR /app

# Install puppeteer dependencies
RUN apt-get update && apt-get install -y \
    ca-certificates \
    fonts-liberation \
    libasound2 \
    libatk-bridge2.0-0 \
    libatk1.0-0 \
    libcups2 \
    libdbus-1-3 \
    libgdk-pixbuf2.0-0 \
    libnspr4 \
    libnss3 \
    libx11-xcb1 \
    libxcomposite1 \
    libxdamage1 \
    libxfixes3 \
    libxrandr2 \
    libgbm1 \
    libgtk-3-0 \
    libxss1 \
    libxtst6 \
    xdg-utils \
    wget \
    && rm -rf /var/lib/apt/lists/*

COPY package*.json ./
RUN npm ci

COPY . .

# Local runs prompt on stdin; a container has no TTY, so select the strategy
# from the environment. BOT_BASE_URL defaults to the external Spribe game this
# bot was written for; override it only when targeting a compatible client.
ENV BOT_STRATEGY=moderate \
    BOT_HEADLESS=true

EXPOSE 3000

CMD ["node", "index.js"]
