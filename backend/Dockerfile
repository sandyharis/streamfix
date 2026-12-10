FROM node:18-alpine
# Install Docker CLI untuk kontrol scale dari backend
RUN apk add --no-cache docker-cli
WORKDIR /app
COPY package*.json ./
RUN npm install
COPY . .
EXPOSE 3001
CMD ["node", "app.js"]
