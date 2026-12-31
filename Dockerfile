FROM node:20-alpine
WORKDIR /app
COPY . /app
ENV NODE_ENV=production PORT=8080
EXPOSE 8080
USER node
CMD ["node", "server.js"]
