FROM node:20-slim

WORKDIR /app

COPY package*.json ./
RUN npm ci

COPY . .

# Node images default to root; drop privileges before starting the service.
USER node
EXPOSE 3000

CMD ["npm", "start"]
