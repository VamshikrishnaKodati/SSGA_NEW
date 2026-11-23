# SSGA – Salary Statement Generation Application

**A centralized Salary Statement Generation and Payroll Management System**

SSGA (Salary Statement Generation Application) is an enterprise-oriented payroll management solution designed to simplify employee salary management, automate salary calculations, manage payroll processing, and generate accurate monthly salary statements.

The application provides centralized employee records, configurable salary components, structured payroll workflows, controlled data imports, approval mechanisms, and salary statement generation.

---

## 🚀 Key Features

### 1. Employee Management
- Centralized Employee Master Management.
- Employee personal and professional information.
- Organization, Wing, and Division management.
- Employee designation and employment details.
- Bank account and statutory information.
- Employee salary structure management.
- Support for all 42 configured salary parameters.

### 2. Salary Management
- Configurable salary components.
- Earnings and deductions management.
- Basic Pay and allowances.
- Gross salary calculation.
- Total deductions calculation.
- Net salary calculation.
- Monthly salary records.
- Employee-wise salary information.

### 3. Payroll Processing
- Monthly payroll preparation.
- Salary input management.
- Payroll validation.
- Salary calculation and verification.
- Payroll submission and approval.
- Finalization of approved payroll.
- Protection against duplicate payroll processing.

### 4. Salary Statement Generation
- Employee-wise salary statements.
- Monthly salary statement generation.
- Earnings and deductions breakdown.
- Gross salary calculation.
- Total deductions.
- Final net salary.
- Salary statement viewing and downloading.

### 5. Data Import Management

A controlled import workflow for managing bulk organizational and payroll data.

Supported import categories:
- Employee Master Import
- Salary Structure Import
- Monthly Payroll Input Import
- Organization Master Import

Import workflow:

1. Upload Excel/CSV files.
2. Inspect uploaded data.
3. Map source columns to system fields.
4. Validate employee and salary information.
5. Review errors and warnings.
6. Submit data for approval.
7. Revalidate before committing.
8. Commit approved records.
9. Generate reconciliation and audit records.

**Data Integrity:** Uploaded data is processed through staging and validation before being committed to live database tables.

### 6. Role-Based Access Control (RBAC)

The application supports role-based access to ensure that users can access only the modules and operations permitted by their assigned roles.

Supported roles:

| Role | Responsibility |
|---|---|
| System Administrator | System configuration and administration |
| Organization Administrator | Organization-level management |
| Wing Administrator | Wing-level administration |
| Division Administrator | Division-level management |
| Payroll Operator | Payroll preparation and processing |
| Approving Authority | Payroll verification and approval |
| Finalizer | Final payroll authorization and locking |
| Report User | Access to authorized reports |
| Employee | Access to own salary statements |
| Auditor | Audit and transaction review |

### 7. Payroll Approval Workflow

The payroll process follows a controlled separation of responsibilities.

**Payroll Operator → Approving Authority → Finalizer**

- Operator prepares and validates payroll.
- Approving Authority independently reviews and approves, rejects, or returns payroll.
- Finalizer locks approved payroll records.
- Finalized payroll becomes available for salary statement generation.

An operator cannot approve their own payroll batch.

Finalization represents payroll authorization, not confirmation of bank payment.

---

## 🛠️ Technology Stack

| Layer | Technology |
|---|---|
| Frontend | React.js |
| Build Tool | Vite |
| Backend | Java, Spring Boot |
| Database | PostgreSQL |
| API | REST APIs |
| Backend Build | Maven |
| Database Access | Spring Data JPA / Hibernate |
| Version Control | Git & GitHub |

---

## 🏗️ System Architecture

```text
             SSGA APPLICATION
                    |
          +---------+---------+
          |                   |
       FRONTEND            BACKEND
          |                   |
     React.js             Spring Boot
          |                   |
     Vite Build            REST APIs
                              |
                    Business Logic Layer
                              |
                    Validation & RBAC
                              |
                       PostgreSQL
                              |
             +-----------------------------+
             |             |               |
         Employees      Payroll       Salary Components
             |             |               |
             +-------------+---------------+
                           |
                 Salary Statement
                    Generation
```

---

## 🗄️ Database Structure

The PostgreSQL database is designed to manage organizational information, employees, salary components, and payroll-related records.

Core database entities include:

- `organizations`
- `wings`
- `divisions`
- `employees`
- `salary_components`
- `employee_salary_values`

Additional payroll, user management, approval, import, and audit tables support the wider application workflow.

### Salary Calculation

The system calculates employee salary using configured earnings and deductions.

```text
Gross Salary = Total Earnings

Total Deductions = Sum of All Deductions

Net Salary = Gross Salary - Total Deductions
```

The net salary represents the final salary payable to the employee, based on configured payroll rules.

---

## ⚙️ Installation and Setup

### Prerequisites

Install the following software:

- Java JDK
- Node.js and npm
- PostgreSQL
- Git
- IDE (IntelliJ IDEA / VS Code)

### 1. Clone the Repository

```bash
git clone YOUR_GITHUB_REPOSITORY_URL
```

```bash
cd SSGA
```

### 2. Database Configuration

Create a PostgreSQL database:

```sql
CREATE DATABASE ssga_db;
```

Configure the database connection in the Spring Boot application configuration.

Example configuration:

```properties
spring.datasource.url=jdbc:postgresql://localhost:5432/ssga_db
spring.datasource.username=${DB_USERNAME}
spring.datasource.password=${DB_PASSWORD}

spring.datasource.driver-class-name=org.postgresql.Driver
```

Use your actual database credentials through environment variables.

### 3. Run the Backend

Navigate to the backend directory:

```bash
cd backend
```

Run the Spring Boot application on Windows:

```powershell
.\mvnw.cmd spring-boot:run
```

Alternatively, on Linux/macOS:

```bash
./mvnw spring-boot:run
```

### 4. Run the Frontend

Navigate to the frontend directory:

```bash
cd frontend
```

Install dependencies:

```bash
npm install
```

Start the development server:

```bash
npm run dev
```

Open the local development URL displayed in the terminal.

---

## 🔐 Security and Data Integrity

The application is designed around the following security principles:

- Role-Based Access Control.
- Organization-level access restrictions.
- Employee-specific salary statement access.
- Separation of payroll preparation and approval.
- Controlled payroll finalization.
- Import staging and validation.
- Duplicate record protection.
- Transaction-based database operations.
- Audit trail for important operations.
- Protection against unauthorized employee data access.

Employees should only be able to view and download their own salary statements through authenticated server-side authorization.

---

## 🎯 Project Objectives

1. Digitize employee salary management.
2. Reduce manual payroll calculations.
3. Improve salary calculation accuracy.
4. Centralize employee and organizational records.
5. Automate payroll preparation and approval.
6. Generate structured monthly salary statements.
7. Improve data security and accountability.
8. Provide transparent payroll administration.

---

## 🔮 Future Enhancements

- Advanced payroll analytics and dashboards.
- Automated email distribution of salary statements.
- Additional authentication integrations (LDAP / Active Directory / SSO).
- Enhanced payroll reporting.
- Payment reconciliation integration.
- Advanced audit and compliance reporting.

---

## 👨‍💻 Developer

**Kodati Vamshi Krishna**

Full Stack Developer | AI & Data Science

- GitHub: https://github.com/VamshikrishnaKodati
- LinkedIn: https://www.linkedin.com/in/vamshi-krishna-22b3a3265/

---

## 📌 Project

**SSGA – Salary Statement Generation Application**

Built to streamline employee management, payroll processing, and salary statement generation through a centralized digital platform.

---

*Developed as an enterprise-oriented payroll management application.*
