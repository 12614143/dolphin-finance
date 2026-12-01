FROM alpine:3.20

RUN apk add --no-cache ca-certificates tzdata && \
    cp /usr/share/zoneinfo/Asia/Shanghai /etc/localtime && \
    echo "Asia/Shanghai" > /etc/timezone

WORKDIR /app

# 将已构建好的 Linux 二进制文件（dolphin-finance-server）与 config.env 放在同级目录
COPY dolphin-finance-server /app/dolphin-finance-server
COPY config.env /app/config.env
RUN chmod +x /app/dolphin-finance-server

ENV LISTEN_ADDR=:8080
ENV DATA_DIR=/app/data
ENV LOGS_DIR=/app/logs
ENV TZ=Asia/Shanghai

EXPOSE 8080

VOLUME ["/app/data", "/app/logs"]

ENTRYPOINT ["/app/dolphin-finance-server"]
