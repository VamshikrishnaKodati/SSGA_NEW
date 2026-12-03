FROM maven:3.9-eclipse-temurin-21 AS build
WORKDIR /app
COPY pom.xml .
COPY src ./src
RUN mvn -q -DskipTests package

FROM eclipse-temurin:21-jre
WORKDIR /app
COPY --from=build /app/target/*.jar /app/app.jar
ENV JAVA_TOOL_OPTIONS="-Duser.timezone=Asia/Kolkata"
EXPOSE 8081
CMD ["sh", "-c", "java -jar /app/app.jar --server.port=${PORT:-8081} --server.address=0.0.0.0"]
