# The Fancy Odds API MCP server in a container, over stdio:
#   docker build -t fancyodds-mcp .
#   docker run -i --rm -e FANCYODDS_KEY=fg_test_... fancyodds-mcp
# Without FANCYODDS_KEY only the documentation tools work.
FROM node:22-alpine
WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund
COPY src ./src
USER node
ENTRYPOINT ["node", "src/stdio.js"]
